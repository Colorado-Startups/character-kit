//! Shared 30-command native Tauri interface enforcing custody, approval digests, IAP gates, and allowlists.

use std::time::Duration;

use character_kit_core::{
    approval::ApprovalView,
    bundle::Bundle,
    cloudflare,
    desk::{self, DeskRequest, DeskResponse},
    entitlements::{EntitlementSnapshot, SkuEntry},
    files,
    github::{self, PollStage, PollStatus, PublicDevicePrompt},
    net::{self, AuditFetchResult, HttpBridgeRequest, HttpBridgeResponse},
    oauth::{self, Flow},
    state::StateStore,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_dialog::{Dialog, DialogExt};
use tauri_plugin_opener::{Opener, OpenerExt};

use crate::state::PluginState;

const OAUTH_WAIT_TIMEOUT: Duration = Duration::from_secs(300);
const HEALTH_WAIT_TRIES: u32 = 30;
const HEALTH_WAIT_GAP: Duration = Duration::from_secs(4);

/// Returns `true` only when `label` identifies a dedicated `approve-*` approval window.
pub fn is_approval_window_label(label: &str) -> bool {
    label.starts_with("approve-") && label.len() > "approve-".len()
}

fn require_approval_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<String, String> {
    let label = window.label();
    if !is_approval_window_label(label) {
        return Err(format!("{label} is not an approval window"));
    }
    Ok(label.to_owned())
}

fn connect_err_msg(err: oauth::ConnectError) -> String {
    match err {
        oauth::ConnectError::Denied => String::from("Sign-in permission was declined"),
        oauth::ConnectError::Refused(msg)
        | oauth::ConnectError::Network(msg)
        | oauth::ConnectError::Local(msg) => msg,
        oauth::ConnectError::TimedOut => String::from("Sign-in timed out before answering"),
        oauth::ConnectError::Cancelled => String::from("Sign-in was cancelled"),
    }
}

/// Request payload for `cf_deploy`. Worker code always comes from bundled `config.bundle_json`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployRequest {
    pub account_id: Option<String>,
    pub subdomain: Option<String>,
    pub script_name: String,
    #[serde(default)]
    pub d1_name: Option<String>,
    #[serde(default)]
    pub secret_keys: Vec<String>,
    #[serde(default)]
    pub adding_crons: usize,
    #[serde(default)]
    pub bundle_key: Option<String>,
}

/// Result returned by `cf_deploy` after health check confirmation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployResult {
    pub account_id: String,
    pub script_name: String,
    pub worker_url: String,
    pub d1_id: Option<String>,
    pub applied_secrets: Vec<String>,
}

/// Request payload for `gh_create_repo`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoRequest {
    pub owner: Option<String>,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub commit_message: Option<String>,
    #[serde(default)]
    pub files: Vec<github::SeedFile>,
    #[serde(default)]
    pub enable_actions_pr: bool,
}

/// Result returned by `gh_create_repo`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoResult {
    pub repo: github::RepoInfo,
    pub commit_sha: Option<String>,
}

#[tauri::command]
pub async fn secret_has(key: String, state: State<'_, PluginState>) -> Result<bool, String> {
    state.secrets.has(&state.config.service_id, &key).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn secret_set(
    key: String,
    value: String,
    state: State<'_, PluginState>,
) -> Result<(), String> {
    state.secrets.set(&state.config.service_id, &key, &value).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn secret_delete(key: String, state: State<'_, PluginState>) -> Result<(), String> {
    state.secrets.delete(&state.config.service_id, &key).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn secret_clear_all(state: State<'_, PluginState>) -> Result<(), String> {
    for key in &state.config.writable_secrets {
        state.secrets.delete(&state.config.service_id, key).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn secret_get(
    key: String,
    state: State<'_, PluginState>,
) -> Result<Option<String>, String> {
    if !state.readable_secrets.contains(&key) {
        return Err(format!("{key} is not in the readable secrets subset"));
    }
    state.secrets.get(&state.config.service_id, &key).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn approve_ready<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, PluginState>,
) -> Result<ApprovalView, String> {
    let label = require_approval_window(&window)?;
    state
        .approval
        .view(&label)
        .ok_or_else(|| String::from("No pending approval payload for this window"))
}

#[tauri::command]
pub fn approve_answer<R: Runtime>(
    window: WebviewWindow<R>,
    approved: bool,
    digest: String,
    state: State<'_, PluginState>,
) -> Result<bool, String> {
    let label = require_approval_window(&window)?;
    let accepted = state.approval.answer_with_digest(&label, approved, &digest);
    if !accepted {
        return Err(String::from("Approval digest mismatch or expired prompt"));
    }
    let _ = window.close();
    Ok(true)
}

#[tauri::command]
pub async fn cf_connect<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<bool, String> {
    if app.try_state::<Opener<R>>().is_none() {
        return Err(String::from("tauri-plugin-opener must be registered on the host app"));
    }
    let provider = state
        .config
        .cf_provider
        .clone()
        .ok_or_else(|| String::from("Cloudflare OAuth provider is not configured"))?;
    let (generation, cancel_rx) = state.cf_slot.begin();
    let flow = Flow::begin(provider, &state.config.app_name).await.map_err(|e| {
        state.cf_slot.cancel();
        connect_err_msg(e)
    })?;
    if let Err(err) = app.opener().open_url(&flow.url, None::<&str>) {
        state.cf_slot.cancel();
        return Err(err.to_string());
    }
    let token =
        flow.finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx).await.map_err(connect_err_msg)?;
    let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
    if !state.cf_slot.is_current(generation) {
        return Err(String::from("Cloudflare sign-in was cancelled"));
    }
    state.persist_cf_token(&token)?;
    *guard = Some(token);
    Ok(true)
}

#[tauri::command]
pub async fn cf_disconnect(state: State<'_, PluginState>) -> Result<(), String> {
    state.cf_slot.cancel();
    let (token, clear_res) = {
        let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        let taken = guard.take();
        let res = state.clear_cf_token();
        (taken, res)
    };
    if let (Some(tok), Some(provider)) = (token, state.config.cf_provider.clone())
        && let Some(bearer) = tok.bearer()
    {
        let _ = oauth::revoke(&state.http, &provider, bearer).await;
    }
    clear_res
}

#[tauri::command]
pub async fn cf_accounts(
    state: State<'_, PluginState>,
) -> Result<Vec<cloudflare::Account>, String> {
    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    api.accounts().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cf_deploy<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: CfDeployRequest,
) -> Result<CfDeployResult, String> {
    let bundle_raw = match req.bundle_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        Some(key) => state
            .config
            .bundles
            .get(key)
            .map(String::as_str)
            .ok_or_else(|| format!("Unknown Worker bundle key: {key}"))?,
        None => state
            .config
            .bundle_json
            .as_deref()
            .ok_or_else(|| String::from("No verified Worker bundle configured for this app"))?,
    };
    let bundle = Bundle::from_json(bundle_raw).map_err(|e| e.to_string())?;
    let clean_script =
        cloudflare::validate_script_name(&req.script_name).map_err(|e| e.to_string())?;

    let mut secret_pairs: Vec<(String, String)> = Vec::new();
    for key in &req.secret_keys {
        cloudflare::validate_secret_name(key).map_err(|e| e.to_string())?;
        let val = state
            .secrets
            .get(&state.config.service_id, key)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Secret {key} is not set yet"))?;
        secret_pairs.push((key.clone(), val));
    }

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    let acct = match req.account_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => cloudflare::validate_account_id(id).map_err(|e| e.to_string())?.to_owned(),
        None => {
            api.account_for_subdomain(req.subdomain.as_deref()).await.map_err(|e| e.to_string())?
        }
    };
    let clean_d1_name = req
        .d1_name
        .as_deref()
        .map(cloudflare::validate_d1_name)
        .transpose()
        .map_err(|e| e.to_string())?;
    // Pre-validate upload metadata and multipart body before requesting approval or creating D1.
    bundle
        .form_with_d1_binding(
            clean_d1_name.as_ref().map(|_| "00000000-0000-4000-8000-000000000000"),
        )
        .map_err(|e| e.to_string())?;
    let exists = api.script_exists(&acct, &clean_script).await.map_err(|e| e.to_string())?;
    let existing_d1 = match clean_d1_name.as_deref() {
        Some(name) => api.find_d1(&acct, name).await.map_err(|e| e.to_string())?,
        None => None,
    };
    let adding_d1 = clean_d1_name.is_some() && existing_d1.is_none();
    let limits = api
        .check_free_plan_limits(&acct, !exists, adding_d1, req.adding_crons)
        .await
        .map_err(|e| e.to_string())?;

    let secret_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
    let summary = json!({
        "action": "cf_deploy",
        "accountId": acct,
        "scriptName": clean_script,
        "manifestSha256": bundle.manifest_sha256,
        "replacesExistingWorker": exists,
        "d1DatabaseName": clean_d1_name,
        "d1BindingName": clean_d1_name.as_ref().map(|_| bundle.d1_binding_name()),
        "reusesExistingD1": existing_d1.is_some(),
        "migrationCount": bundle.migrations.len(),
        "secretNames": secret_names,
        "warnings": limits.warnings,
    });
    state.request_approval(&app, "Approve Cloudflare Deploy", &summary).await?;

    let fresh_bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &fresh_bearer);

    let (d1_id, d1_plan) = match clean_d1_name.as_deref() {
        Some(name) => {
            let db = api.ensure_d1_database(&acct, name).await.map_err(|e| e.to_string())?;
            (Some(db.uuid), bundle.migration_plan())
        }
        None => (None, Vec::new()),
    };

    let (content_type, body) =
        bundle.form_with_d1_binding(d1_id.as_deref()).map_err(|e| e.to_string())?;
    if let Some(ref uuid) = d1_id
        && !d1_plan.is_empty()
    {
        api.apply_d1_migrations(&acct, uuid, &d1_plan).await.map_err(|e| e.to_string())?;
    }
    api.upload_script(&acct, &clean_script, &content_type, body)
        .await
        .map_err(|e| e.to_string())?;

    let pair_refs: Vec<(&str, &str)> =
        secret_pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let applied_secrets = if pair_refs.is_empty() {
        Vec::new()
    } else {
        api.set_secrets(&acct, &clean_script, &pair_refs)
            .await
            .map_err(|e| cloudflare::half_done("app-secret")(e).to_string())?
    };

    let worker_url = api
        .enable_subdomain(&acct, &clean_script)
        .await
        .map_err(|e| cloudflare::half_done("address")(e).to_string())?;

    cloudflare::wait_for_health(
        &state.http,
        &worker_url,
        "/api/health",
        None,
        HEALTH_WAIT_TRIES,
        HEALTH_WAIT_GAP,
    )
    .await?;

    Ok(CfDeployResult {
        account_id: acct,
        script_name: clean_script,
        worker_url,
        d1_id,
        applied_secrets,
    })
}

#[tauri::command]
pub async fn cf_set_secrets<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    account_id: String,
    script_name: String,
    secret_keys: Vec<String>,
) -> Result<Vec<String>, String> {
    let acct = cloudflare::validate_account_id(&account_id).map_err(|e| e.to_string())?.to_owned();
    let clean_script = cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
    let mut secret_pairs: Vec<(String, String)> = Vec::new();
    for key in &secret_keys {
        cloudflare::validate_secret_name(key).map_err(|e| e.to_string())?;
        let val = state
            .secrets
            .get(&state.config.service_id, key)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Secret {key} is not set yet"))?;
        secret_pairs.push((key.clone(), val));
    }
    let key_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
    let summary = json!({
        "action": "cf_set_secrets",
        "accountId": acct,
        "scriptName": clean_script,
        "secretNames": key_names,
    });
    state.request_approval(&app, "Approve Worker Secrets", &summary).await?;

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    let pair_refs: Vec<(&str, &str)> =
        secret_pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    api.set_secrets(&acct, &clean_script, &pair_refs).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cf_remove<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    account_id: String,
    script_name: String,
) -> Result<bool, String> {
    let acct = cloudflare::validate_account_id(&account_id).map_err(|e| e.to_string())?.to_owned();
    let clean_script = cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
    let summary = json!({
        "action": "cf_remove",
        "accountId": acct,
        "scriptName": clean_script,
    });
    state.request_approval(&app, "Approve Worker Removal", &summary).await?;

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    api.remove_script(&acct, &clean_script).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn gh_device_start(state: State<'_, PluginState>) -> Result<PublicDevicePrompt, String> {
    let client_id = state
        .config
        .gh_client_id
        .as_deref()
        .ok_or_else(|| String::from("GitHub App client ID is not configured"))?;
    state.start_gh_device(client_id).await
}

#[tauri::command]
pub async fn gh_device_poll(state: State<'_, PluginState>) -> Result<PollStatus, String> {
    let client_id = state
        .config
        .gh_client_id
        .as_deref()
        .ok_or_else(|| String::from("GitHub App client ID is not configured"))?;
    match state
        .gh_auth
        .poll_staged(&state.http, github::ACCESS_TOKEN_URL, client_id)
        .await
        .map_err(|e| e.to_string())?
    {
        PollStage::Pending { interval } => Ok(PollStatus::Pending { interval }),
        PollStage::SlowDown { interval } => Ok(PollStatus::SlowDown { interval }),
        PollStage::Authorized(staged) => {
            state.commit_gh_authorized(staged)?;
            Ok(PollStatus::Authorized)
        }
    }
}

#[tauri::command]
pub fn gh_disconnect(state: State<'_, PluginState>) -> Result<(), String> {
    state.disconnect_gh()
}

#[tauri::command]
pub async fn gh_orgs(state: State<'_, PluginState>) -> Result<Vec<github::OrgEntry>, String> {
    let bearer = state.gh_bearer()?;
    let api = github::Api::new(&state.http, &bearer);
    api.list_orgs().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn gh_create_repo<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: GhCreateRepoRequest,
) -> Result<GhCreateRepoResult, String> {
    let clean_name = github::validate_repo_name(&req.name).map_err(|e| e.to_string())?;
    let clean_owner = req
        .owner
        .as_deref()
        .map(github::validate_org_name)
        .transpose()
        .map_err(|e| e.to_string())?;
    let clean_branch = req
        .branch
        .as_deref()
        .map(github::validate_branch_name)
        .transpose()
        .map_err(|e| e.to_string())?;
    for file in &req.files {
        github::validate_seed_path(&file.path).map_err(|e| e.to_string())?;
    }
    let file_paths: Vec<&str> = req.files.iter().map(|f| f.path.as_str()).collect();
    let summary = json!({
        "action": "gh_create_repo",
        "owner": clean_owner,
        "repoName": clean_name,
        "branch": clean_branch,
        "private": true,
        "fileCount": req.files.len(),
        "filePaths": file_paths,
        "enableActionsPr": req.enable_actions_pr,
    });
    state.request_approval(&app, "Approve Private Repository Setup", &summary).await?;

    let bearer = state.gh_bearer()?;
    let api = github::Api::new(&state.http, &bearer);
    let repo = api
        .ensure_private_repo(clean_owner.as_deref(), &clean_name, &req.description)
        .await
        .map_err(|e| e.to_string())?;

    let (owner_login, repo_slug) =
        github::validate_full_name(&repo.full_name).map_err(|e| e.to_string())?;

    let commit_sha = if req.files.is_empty() {
        None
    } else {
        let branch = clean_branch.as_deref().unwrap_or(&repo.default_branch);
        api.ensure_branch(&owner_login, &repo_slug, &repo.default_branch, branch)
            .await
            .map_err(|e| e.to_string())?;
        let msg = req.commit_message.as_deref().unwrap_or("Seed repository files");
        let sha = api
            .seed_files_single_commit(&owner_login, &repo_slug, branch, msg, &req.files)
            .await
            .map_err(|e| e.to_string())?;
        Some(sha)
    };

    if req.enable_actions_pr {
        api.enable_actions_pr_creation(&owner_login, &repo_slug)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(GhCreateRepoResult { repo, commit_sha })
}

#[tauri::command]
pub async fn oauth_loopback_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    provider_id: String,
) -> Result<String, String> {
    if app.try_state::<Opener<R>>().is_none() {
        return Err(String::from("tauri-plugin-opener must be registered on the host app"));
    }
    let provider = state
        .config
        .oauth_providers
        .get(&provider_id)
        .cloned()
        .ok_or_else(|| format!("Unknown OAuth provider: {provider_id}"))?;

    let slot = {
        let mut map = state.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(provider_id.clone()).or_default();
        let (generation, cancel_rx) = entry.slot.begin();
        entry.generation = generation;
        entry.flow = None;
        entry.cancel_rx = Some(cancel_rx);
        generation
    };

    let flow = Flow::begin(provider, &state.config.app_name).await.map_err(connect_err_msg)?;
    let auth_url = flow.url.clone();
    if let Err(err) = app.opener().open_url(&auth_url, None::<&str>) {
        return Err(err.to_string());
    }

    let mut map = state.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
    let Some(entry) = map.get_mut(&provider_id) else {
        return Err(String::from("OAuth session missing"));
    };
    if !entry.slot.is_current(slot) {
        return Err(String::from("OAuth sign-in was superseded"));
    }
    entry.flow = Some(flow);
    Ok(auth_url)
}

#[tauri::command]
pub async fn oauth_loopback_wait(
    state: State<'_, PluginState>,
    provider_id: String,
) -> Result<bool, String> {
    let (generation, flow, cancel_rx) = {
        let mut map = state.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = map.get_mut(&provider_id) else {
            return Err(format!("No pending sign-in for provider {provider_id}"));
        };
        let generation = entry.generation;
        let flow = entry
            .flow
            .take()
            .ok_or_else(|| format!("Call oauth_loopback_start first for {provider_id}"))?;
        let cancel_rx = entry
            .cancel_rx
            .take()
            .ok_or_else(|| format!("Missing cancellation handle for {provider_id}"))?;
        (generation, flow, cancel_rx)
    };

    let token =
        flow.finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx).await.map_err(connect_err_msg)?;
    let mut tokens = state.oauth_tokens.lock().unwrap_or_else(|e| e.into_inner());
    let current = {
        let map = state.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&provider_id).is_some_and(|e| e.slot.is_current(generation))
    };
    if !current {
        return Err(String::from("OAuth sign-in was cancelled"));
    }
    tokens.insert(provider_id, token);
    Ok(true)
}

#[tauri::command]
pub async fn http_request(
    state: State<'_, PluginState>,
    req: HttpBridgeRequest,
) -> Result<HttpBridgeResponse, String> {
    net::http_request_allowed(
        &state.http_allowlist,
        &req,
        &state.config.user_agent,
        net::DEFAULT_MAX_BYTES,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fetch_public_https(
    state: State<'_, PluginState>,
    url: String,
    max_bytes: Option<usize>,
) -> Result<AuditFetchResult, String> {
    let parsed = net::validate_public_https_url(&url).map_err(|e| e.to_string())?;
    net::fetch_verified_https(
        parsed,
        &state.config.user_agent,
        max_bytes.unwrap_or(net::DEFAULT_MAX_BYTES),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_download<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    if app.try_state::<Dialog<R>>().is_none() {
        return Err(String::from("tauri-plugin-dialog must be registered on the host app"));
    }
    let ext_refs: Vec<&str> =
        state.config.allowed_save_extensions.iter().map(String::as_str).collect();
    let safe_name = files::validate_save_name(&name, &ext_refs).map_err(|e| e.to_string())?;
    let ext = safe_name.rsplit('.').next().unwrap_or("zip").to_owned();
    let filter_label = state.config.app_name.clone();
    let app_clone = app.clone();

    let picked = tokio::task::spawn_blocking(move || {
        app_clone
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .add_filter(&filter_label, &[ext.as_str()])
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(file_path) = picked else {
        return Err(String::from("Save cancelled"));
    };
    let path_buf = file_path.into_path().map_err(|e| e.to_string())?;
    files::write_user_selected(&path_buf, &bytes).map_err(|e| e.to_string())?;
    Ok(path_buf.display().to_string())
}

#[tauri::command]
pub fn state_load<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<Option<String>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let store = StateStore::new(dir.join(&state.config.state_filename));
    store.load().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn state_save<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    state_json: String,
) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let store = StateStore::new(dir.join(&state.config.state_filename));
    store.save(&state_json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn iap_catalog(state: State<'_, PluginState>) -> Vec<SkuEntry> {
    state.config.iap_catalog.clone()
}

#[tauri::command]
pub fn iap_entitlements(state: State<'_, PluginState>) -> Result<EntitlementSnapshot, String> {
    state.current_entitlements()
}

#[tauri::command]
pub fn iap_purchase(
    state: State<'_, PluginState>,
    sku_id: String,
) -> Result<EntitlementSnapshot, String> {
    state
        .entitlement_backend
        .purchase(state.config.entitlements_mode, &state.config.iap_catalog, sku_id.trim())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn iap_restore(state: State<'_, PluginState>) -> Result<EntitlementSnapshot, String> {
    state
        .entitlement_backend
        .restore(state.config.entitlements_mode, &state.config.iap_catalog)
        .map_err(|e| e.to_string())
}

/// Validates entitlement unlocks and runs a Character Desk request without exposing BYOK keys.
pub async fn run_character_desk_chat(
    state: &PluginState,
    req: &DeskRequest,
    ollama_base_override: Option<&str>,
) -> Result<DeskResponse, String> {
    if let Some(slug) = req.character_slug.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let entitlements = state.current_entitlements()?;
        let unlocked =
            entitlements.full_team || entitlements.unlocked_slugs.iter().any(|u| u == slug);
        if !unlocked {
            return Err(desk::DeskError::LockedCharacter(slug.to_owned()).to_string());
        }
    }

    let api_key = if req.provider.is_remote() {
        let key_name = req
            .api_key_secret_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                format!("Add your {} API key in Settings before chatting", req.provider.as_str())
            })?;
        state.secrets.get(&state.config.service_id, key_name).map_err(|e| e.to_string())?
    } else {
        None
    };

    desk::send_desk_chat(req, api_key.as_deref(), &state.config.user_agent, ollama_base_override)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn character_desk_chat(
    state: State<'_, PluginState>,
    req: DeskRequest,
) -> Result<DeskResponse, String> {
    run_character_desk_chat(&state, &req, None).await
}
