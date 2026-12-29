//! Shared 37-command native Tauri interface enforcing custody, approval digests, IAP gates, and allowlists.

use std::time::Duration;

use character_kit_core::{
    approval::ApprovalView,
    bundle::{self, Bundle},
    cloudflare,
    desk::{self, DeskChatRequest, DeskChatResponse},
    entitlements::{EntitlementSnapshot, SkuEntry},
    files,
    github::{self, PollStage, PollStatus, PublicDevicePrompt},
    net::{self, AuditFetchResult, HttpBridgeRequest, HttpBridgeResponse},
    oauth::{self, Flow},
    pq_auth::{
        AuthenticationResponseJson, PublicKeyCredentialCreationOptionsJson,
        PublicKeyCredentialRequestOptionsJson, RegistrationResponseJson, SessionSummary,
    },
    state::StateStore,
};
#[cfg(feature = "pq-auth")]
use pq_auth_tauri::{
    AuthenticatedFetchRequest, AuthenticatedFetchResponse, IpcError, LogoutResponse,
};
#[cfg(not(feature = "pq-auth"))]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    pub code: String,
    pub message: String,
}
#[cfg(not(feature = "pq-auth"))]
impl IpcError {
    pub fn new(code: &str, message: &str) -> Self {
        Self { code: code.to_owned(), message: message.to_owned() }
    }
}
#[cfg(not(feature = "pq-auth"))]
#[derive(Debug, Clone, Deserialize)]
pub struct AuthenticatedFetchRequest {}
#[cfg(not(feature = "pq-auth"))]
#[derive(Debug, Clone, Serialize)]
pub struct AuthenticatedFetchResponse {}
#[cfg(not(feature = "pq-auth"))]
#[derive(Debug, Clone, Serialize)]
pub struct LogoutResponse {}
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};
#[cfg(desktop)]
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
    pub workers_ai_binding: Option<String>,
    #[serde(default)]
    pub artifacts_bindings: Vec<bundle::ArtifactsBinding>,
    #[serde(default)]
    pub health_path: Option<String>,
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
    pub workers_ai_binding: Option<String>,
    pub artifacts_bindings: Vec<bundle::ArtifactsBinding>,
    pub applied_secrets: Vec<String>,
}

const WORKERS_AI_BILLING_WARNING: &str = "Workers AI binding attached: 10,000 Neurons/day free; Paid Cloudflare accounts bill $0.011/1,000 Neurons past free allocation";

fn resolve_workers_ai_binding(
    bundle: &Bundle,
    requested: Option<&str>,
) -> Result<Option<String>, String> {
    let explicit = requested
        .map(bundle::validate_worker_binding_name)
        .transpose()
        .map_err(|e| e.to_string())?
        .map(str::to_owned);
    Ok(explicit.or_else(|| bundle.ai_binding_name()))
}

fn resolve_artifacts_bindings(
    bundle: &Bundle,
    requested: &[bundle::ArtifactsBinding],
) -> Result<Vec<bundle::ArtifactsBinding>, String> {
    let mut resolved = bundle.artifacts_bindings().map_err(|e| e.to_string())?;
    for extra in requested {
        let valid = bundle::validate_artifacts_binding(&extra.name, &extra.namespace)
            .map_err(|e| e.to_string())?;
        if let Some(existing) = resolved.iter().find(|b| b.name == valid.name) {
            if existing.namespace != valid.namespace {
                return Err(format!(
                    "Conflicting Artifacts binding namespaces for {}: {} and {}",
                    valid.name, existing.namespace, valid.namespace
                ));
            }
            continue;
        }
        resolved.push(valid);
    }
    Ok(resolved)
}

struct CfDeploySummaryArgs<'a> {
    account_id: &'a str,
    script_name: &'a str,
    bundle: &'a Bundle,
    replaces_existing_worker: bool,
    d1_database_name: Option<&'a str>,
    reuses_existing_d1: bool,
    workers_ai_binding: Option<&'a str>,
    artifacts_bindings: &'a [bundle::ArtifactsBinding],
    health_path: &'a str,
    secret_names: &'a [&'a str],
}

fn build_cf_deploy_summary(
    args: CfDeploySummaryArgs<'_>,
    warnings: &mut Vec<String>,
) -> serde_json::Value {
    if args.workers_ai_binding.is_some() {
        warnings.push(String::from(WORKERS_AI_BILLING_WARNING));
    }
    json!({
        "action": "cf_deploy",
        "accountId": args.account_id,
        "scriptName": args.script_name,
        "manifestSha256": args.bundle.manifest_sha256,
        "replacesExistingWorker": args.replaces_existing_worker,
        "d1DatabaseName": args.d1_database_name,
        "d1BindingName": args.d1_database_name.map(|_| args.bundle.d1_binding_name()),
        "reusesExistingD1": args.reuses_existing_d1,
        "workersAiBinding": args.workers_ai_binding,
        "artifactsBindings": args.artifacts_bindings,
        "migrationCount": args.bundle.migrations.len(),
        "healthPath": args.health_path,
        "secretNames": args.secret_names,
        "warnings": warnings,
    })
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

fn resolve_bundle_raw<'a>(
    config: &'a crate::config::PluginConfig,
    bundle_key: Option<&str>,
) -> Result<&'a str, String> {
    match bundle_key.map(str::trim).filter(|k| !k.is_empty()) {
        Some(key) => config
            .bundles
            .get(key)
            .map(String::as_str)
            .ok_or_else(|| format!("Unknown Worker bundle key: {key}")),
        None => config
            .bundle_json
            .as_deref()
            .ok_or_else(|| String::from("No verified Worker bundle configured for this app")),
    }
}

#[tauri::command]
pub async fn cf_deploy<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: CfDeployRequest,
) -> Result<CfDeployResult, String> {
    let bundle_raw = resolve_bundle_raw(&state.config, req.bundle_key.as_deref())?;
    let bundle = Bundle::from_json(bundle_raw).map_err(|e| e.to_string())?;
    let clean_script =
        cloudflare::validate_script_name(&req.script_name).map_err(|e| e.to_string())?;
    let health_path =
        cloudflare::validate_health_path(req.health_path.as_deref()).map_err(|e| e.to_string())?;
    let effective_ai_binding =
        resolve_workers_ai_binding(&bundle, req.workers_ai_binding.as_deref())?;
    let effective_artifacts_bindings =
        resolve_artifacts_bindings(&bundle, &req.artifacts_bindings)?;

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
        .form_with_all_bindings(
            clean_d1_name.as_ref().map(|_| "00000000-0000-4000-8000-000000000000"),
            effective_ai_binding.as_deref(),
            &effective_artifacts_bindings,
        )
        .map_err(|e| e.to_string())?;
    let exists = api.script_exists(&acct, &clean_script).await.map_err(|e| e.to_string())?;
    let existing_d1 = match clean_d1_name.as_deref() {
        Some(name) => api.find_d1(&acct, name).await.map_err(|e| e.to_string())?,
        None => None,
    };
    let adding_d1 = clean_d1_name.is_some() && existing_d1.is_none();
    let mut limits = api
        .check_free_plan_limits(&acct, !exists, adding_d1, req.adding_crons)
        .await
        .map_err(|e| e.to_string())?;

    let secret_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
    let summary = build_cf_deploy_summary(
        CfDeploySummaryArgs {
            account_id: &acct,
            script_name: &clean_script,
            bundle: &bundle,
            replaces_existing_worker: exists,
            d1_database_name: clean_d1_name.as_deref(),
            reuses_existing_d1: existing_d1.is_some(),
            workers_ai_binding: effective_ai_binding.as_deref(),
            artifacts_bindings: &effective_artifacts_bindings,
            health_path: &health_path,
            secret_names: &secret_names,
        },
        &mut limits.warnings,
    );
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

    let (content_type, body) = bundle
        .form_with_all_bindings(
            d1_id.as_deref(),
            effective_ai_binding.as_deref(),
            &effective_artifacts_bindings,
        )
        .map_err(|e| e.to_string())?;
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
        &health_path,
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
        workers_ai_binding: effective_ai_binding,
        artifacts_bindings: effective_artifacts_bindings,
        applied_secrets,
    })
}

/// One Worker deployment target inside [`CfDeployMultiRequest`].
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployMultiWorkerSpec {
    pub role: String,
    pub script_name: String,
    pub bundle_key: String,
    #[serde(default)]
    pub custom_domain: Option<String>,
    #[serde(default)]
    pub route_pattern: Option<String>,
    #[serde(default)]
    pub health_path: Option<String>,
    #[serde(default)]
    pub kv_bindings: Vec<bundle::KvBinding>,
    #[serde(default)]
    pub r2_bindings: Vec<bundle::R2Binding>,
    #[serde(default)]
    pub workers_ai_binding: Option<String>,
    #[serde(default)]
    pub artifacts_bindings: Vec<bundle::ArtifactsBinding>,
    #[serde(default)]
    pub secret_keys: Vec<String>,
    #[serde(default)]
    pub receives_pq_signing_secrets: bool,
    #[serde(default)]
    pub receives_pq_verify_keys: bool,
}

/// Request payload for `cf_deploy_multi`: orchestrates multiple Workers under one approval digest.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployMultiRequest {
    pub account_id: Option<String>,
    pub subdomain: Option<String>,
    #[serde(default)]
    pub d1_name: Option<String>,
    #[serde(default)]
    pub kv_titles: Vec<String>,
    #[serde(default)]
    pub r2_buckets: Vec<String>,
    #[serde(default)]
    pub mint_pq_secrets: bool,
    #[serde(default)]
    pub pq_key_id: Option<String>,
    #[serde(default)]
    pub adding_crons: usize,
    pub workers: Vec<CfDeployMultiWorkerSpec>,
}

/// Per-worker metadata returned by `cf_deploy_multi` (never carries secret values).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployMultiWorkerResult {
    pub role: String,
    pub script_name: String,
    pub url: String,
    pub applied_secrets: Vec<String>,
}

/// Result returned by `cf_deploy_multi`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployMultiResult {
    pub account_id: String,
    pub d1_id: Option<String>,
    pub kv_namespaces: Vec<cloudflare::KvNamespace>,
    pub r2_buckets: Vec<String>,
    pub workers: Vec<CfDeployMultiWorkerResult>,
}

#[tauri::command]
pub async fn cf_deploy_multi<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: CfDeployMultiRequest,
) -> Result<CfDeployMultiResult, String> {
    if req.workers.is_empty() {
        return Err(String::from("Multi-worker deploy requires at least one worker"));
    }
    let clean_d1_name = req
        .d1_name
        .as_deref()
        .map(cloudflare::validate_d1_name)
        .transpose()
        .map_err(|e| e.to_string())?;
    let mut clean_kv_titles = Vec::with_capacity(req.kv_titles.len());
    for title in &req.kv_titles {
        clean_kv_titles.push(cloudflare::validate_kv_title(title).map_err(|e| e.to_string())?);
    }
    let mut clean_r2_buckets = Vec::with_capacity(req.r2_buckets.len());
    for bucket in &req.r2_buckets {
        clean_r2_buckets
            .push(cloudflare::validate_r2_bucket_name(bucket).map_err(|e| e.to_string())?);
    }

    let pq_kid = req.pq_key_id.as_deref().unwrap_or("dsa-v2-primary").trim().to_owned();
    if req.mint_pq_secrets
        && (pq_kid.is_empty()
            || pq_kid.len() > 64
            || !pq_kid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    {
        return Err(String::from("Invalid PQ signing key id"));
    }

    struct PreparedWorker<'a> {
        spec: &'a CfDeployMultiWorkerSpec,
        script: String,
        bundle: Bundle,
        ai_binding: Option<String>,
        artifacts: Vec<bundle::ArtifactsBinding>,
        pairs: Vec<(String, String)>,
    }

    let mut prepared: Vec<PreparedWorker<'_>> = Vec::with_capacity(req.workers.len());
    let mut worker_summaries = Vec::with_capacity(req.workers.len());
    let mut manifest_targets = Vec::with_capacity(req.workers.len());
    let mut has_any_ai = false;

    for spec in &req.workers {
        let clean_script =
            cloudflare::validate_script_name(&spec.script_name).map_err(|e| e.to_string())?;
        let bundle_raw = resolve_bundle_raw(&state.config, Some(&spec.bundle_key))?;
        let bundle = Bundle::from_json(bundle_raw).map_err(|e| e.to_string())?;
        let ai_binding = resolve_workers_ai_binding(&bundle, spec.workers_ai_binding.as_deref())?;
        if ai_binding.is_some() {
            has_any_ai = true;
        }
        let artifacts = resolve_artifacts_bindings(&bundle, &spec.artifacts_bindings)?;
        if let Some(ref host) = spec.custom_domain {
            cloudflare::validate_hostname(host).map_err(|e| e.to_string())?;
        }
        if let Some(ref pat) = spec.route_pattern {
            cloudflare::validate_route_pattern(pat).map_err(|e| e.to_string())?;
        }
        if let Some(ref hp) = spec.health_path {
            cloudflare::validate_health_path(Some(hp)).map_err(|e| e.to_string())?;
        }
        let mut pairs = Vec::with_capacity(spec.secret_keys.len());
        for key in &spec.secret_keys {
            cloudflare::validate_secret_name(key).map_err(|e| e.to_string())?;
            let val = state
                .secrets
                .get(&state.config.service_id, key)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Secret {key} is not set yet"))?;
            pairs.push((key.clone(), val));
        }
        bundle
            .form_with_extended_bindings(
                clean_d1_name.as_ref().map(|_| "00000000-0000-4000-8000-000000000000"),
                ai_binding.as_deref(),
                &artifacts,
                &spec.kv_bindings,
                &spec.r2_bindings,
            )
            .map_err(|e| e.to_string())?;

        let mut planned_secret_names: Vec<String> = pairs.iter().map(|(k, _)| k.clone()).collect();
        if req.mint_pq_secrets && spec.receives_pq_signing_secrets {
            for s in ["PQ_SIGNING_SEED_V2", "PQ_KEM_PRIVATE_SEED_V1", "PASSWORD_PEPPER"] {
                planned_secret_names.push(String::from(s));
            }
        }
        if req.mint_pq_secrets && spec.receives_pq_verify_keys {
            planned_secret_names.push(String::from("PQ_VERIFY_KEYS_V2"));
        }
        worker_summaries.push(json!({
            "role": spec.role,
            "scriptName": clean_script,
            "manifestSha256": bundle.manifest_sha256,
            "customDomain": spec.custom_domain,
            "routePattern": spec.route_pattern,
            "kvBindings": spec.kv_bindings,
            "r2Bindings": spec.r2_bindings,
            "workersAiBinding": ai_binding,
            "artifactsBindings": artifacts,
            "secretNames": planned_secret_names,
        }));
        manifest_targets.push(bundle::MultiWorkerTarget {
            role: spec.role.clone(),
            script_name: clean_script.clone(),
            bundle: bundle.clone(),
            custom_domain: spec.custom_domain.clone(),
            route_pattern: spec.route_pattern.clone(),
            health_path: spec.health_path.clone(),
            kv_bindings: spec.kv_bindings.clone(),
            r2_bindings: spec.r2_bindings.clone(),
            secret_keys: spec.secret_keys.clone(),
            receives_pq_signing_secrets: spec.receives_pq_signing_secrets,
            receives_pq_verify_keys: spec.receives_pq_verify_keys,
        });
        prepared.push(PreparedWorker {
            spec,
            script: clean_script,
            bundle,
            ai_binding,
            artifacts,
            pairs,
        });
    }

    let manifest_sha256 = bundle::MultiWorkerBundle::compute_manifest_sha256(&manifest_targets);
    let multi = bundle::MultiWorkerBundle { workers: manifest_targets, manifest_sha256 };
    multi.verify().map_err(|e| e.to_string())?;

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    let acct = match req.account_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => cloudflare::validate_account_id(id).map_err(|e| e.to_string())?.to_owned(),
        None => {
            api.account_for_subdomain(req.subdomain.as_deref()).await.map_err(|e| e.to_string())?
        }
    };
    let mut existing_count = 0usize;
    for item in &prepared {
        if api.script_exists(&acct, &item.script).await.map_err(|e| e.to_string())? {
            existing_count += 1;
        }
    }
    let existing_d1 = match clean_d1_name.as_deref() {
        Some(name) => api.find_d1(&acct, name).await.map_err(|e| e.to_string())?,
        None => None,
    };
    let mut limits = api
        .check_free_plan_limits(
            &acct,
            existing_count < prepared.len(),
            clean_d1_name.is_some() && existing_d1.is_none(),
            req.adding_crons,
        )
        .await
        .map_err(|e| e.to_string())?;
    if has_any_ai {
        limits.warnings.push(String::from(WORKERS_AI_BILLING_WARNING));
    }
    let summary = json!({
        "action": "cf_deploy_multi",
        "accountId": acct,
        "manifestSha256": multi.manifest_sha256,
        "d1DatabaseName": clean_d1_name,
        "kvTitles": clean_kv_titles,
        "r2Buckets": clean_r2_buckets,
        "mintPqSecrets": req.mint_pq_secrets,
        "workers": worker_summaries,
        "warnings": limits.warnings,
    });
    state.request_approval(&app, "Approve Multi-Worker Cloudflare Deploy", &summary).await?;

    let fresh_bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &fresh_bearer);

    let d1_id = match clean_d1_name.as_deref() {
        Some(name) => {
            Some(api.ensure_d1_database(&acct, name).await.map_err(|e| e.to_string())?.uuid)
        }
        None => None,
    };
    let mut provisioned_kv = Vec::with_capacity(clean_kv_titles.len());
    for title in &clean_kv_titles {
        provisioned_kv
            .push(api.ensure_kv_namespace(&acct, title).await.map_err(|e| e.to_string())?);
    }
    let mut provisioned_r2 = Vec::with_capacity(clean_r2_buckets.len());
    for bucket in &clean_r2_buckets {
        provisioned_r2.push(api.ensure_r2_bucket(&acct, bucket).await.map_err(|e| e.to_string())?);
    }

    let minted_pq = if req.mint_pq_secrets {
        Some(character_kit_core::pq_auth::mint_pq_secrets(&pq_kid)?)
    } else {
        None
    };

    let mut results = Vec::with_capacity(prepared.len());
    for PreparedWorker { spec, script: clean_script, bundle, ai_binding, artifacts, pairs } in
        prepared
    {
        if let Some(ref uuid) = d1_id
            && !bundle.migrations.is_empty()
        {
            api.apply_d1_migrations(&acct, uuid, &bundle.migration_plan())
                .await
                .map_err(|e| e.to_string())?;
        }
        let (content_type, body) = bundle
            .form_with_extended_bindings(
                d1_id.as_deref(),
                ai_binding.as_deref(),
                &artifacts,
                &spec.kv_bindings,
                &spec.r2_bindings,
            )
            .map_err(|e| e.to_string())?;
        api.upload_script(&acct, &clean_script, &content_type, body)
            .await
            .map_err(|e| e.to_string())?;

        let mut secret_refs: Vec<(&str, &str)> =
            pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        if let Some(ref pq) = minted_pq {
            if spec.receives_pq_signing_secrets {
                secret_refs.extend(pq.primary_secrets());
            }
            if spec.receives_pq_verify_keys {
                secret_refs.extend(pq.verifier_secrets());
            }
        }
        let applied_secrets = if secret_refs.is_empty() {
            Vec::new()
        } else {
            api.set_secrets(&acct, &clean_script, &secret_refs)
                .await
                .map_err(|e| cloudflare::half_done("app-secret")(e).to_string())?
        };

        let url = if let Some(ref host) = spec.custom_domain {
            let zone = api.find_zone_for_hostname(&acct, host).await.map_err(|e| e.to_string())?;
            api.attach_custom_domain(&acct, &zone.id, host, &clean_script, "production")
                .await
                .map_err(|e| cloudflare::half_done("address")(e).to_string())?;
            format!("https://{}", host.trim().to_ascii_lowercase())
        } else if let Some(ref pat) = spec.route_pattern {
            let host = pat.split('/').next().unwrap_or(pat).trim_start_matches("*.");
            let zone = api.find_zone_for_hostname(&acct, host).await.map_err(|e| e.to_string())?;
            api.attach_route(&zone.id, pat, &clean_script)
                .await
                .map_err(|e| cloudflare::half_done("address")(e).to_string())?;
            format!("https://{host}")
        } else {
            api.enable_subdomain(&acct, &clean_script)
                .await
                .map_err(|e| cloudflare::half_done("address")(e).to_string())?
        };

        if let Some(ref raw_hp) = spec.health_path {
            let hp = cloudflare::validate_health_path(Some(raw_hp)).map_err(|e| e.to_string())?;
            cloudflare::wait_for_health(
                &state.http,
                &url,
                &hp,
                None,
                HEALTH_WAIT_TRIES,
                HEALTH_WAIT_GAP,
            )
            .await?;
        }
        results.push(CfDeployMultiWorkerResult {
            role: spec.role.clone(),
            script_name: clean_script,
            url,
            applied_secrets,
        });
    }

    Ok(CfDeployMultiResult {
        account_id: acct,
        d1_id,
        kv_namespaces: provisioned_kv,
        r2_buckets: provisioned_r2,
        workers: results,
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

#[cfg(any(mobile, test))]
pub(crate) fn write_mobile_download_unique(
    dir: &std::path::Path,
    safe_name: &str,
    bytes: &[u8],
) -> Result<std::path::PathBuf, String> {
    use std::fs::{self, OpenOptions};
    use std::io::Write as _;

    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let (stem, ext) = match safe_name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, Some(e)),
        _ => (safe_name, None),
    };
    for attempt in 0..=999u32 {
        let candidate_name = if attempt == 0 {
            safe_name.to_owned()
        } else if let Some(ext) = ext {
            format!("{stem}-{attempt}.{ext}")
        } else {
            format!("{stem}-{attempt}")
        };
        let path_buf = dir.join(&candidate_name);
        if matches!(fs::symlink_metadata(&path_buf), Ok(m) if m.file_type().is_symlink()) {
            continue;
        }
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        match opts.open(&path_buf) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(bytes).and_then(|()| file.sync_all()) {
                    let _ = fs::remove_file(&path_buf);
                    return Err(err.to_string());
                }
                return Ok(path_buf);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err(format!("Too many existing downloads named {safe_name}"))
}

#[tauri::command]
pub async fn save_download<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let ext_refs: Vec<&str> =
        state.config.allowed_save_extensions.iter().map(String::as_str).collect();
    let safe_name = files::validate_save_name(&name, &ext_refs).map_err(|e| e.to_string())?;
    #[cfg(desktop)]
    {
        if app.try_state::<Dialog<R>>().is_none() {
            return Err(String::from("tauri-plugin-dialog must be registered on the host app"));
        }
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
    #[cfg(mobile)]
    {
        // Mobile sandboxes do not offer a desktop Save As dialog; write uniquely without overwriting.
        let dir = app
            .path()
            .document_dir()
            .or_else(|_| app.path().app_data_dir())
            .map_err(|e| e.to_string())?;
        let path_buf = write_mobile_download_unique(&dir, &safe_name, &bytes)?;
        Ok(path_buf.display().to_string())
    }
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
pub async fn iap_catalog(state: State<'_, PluginState>) -> Result<Vec<SkuEntry>, String> {
    let backend = std::sync::Arc::clone(&state.entitlement_backend);
    let mode = state.config.entitlements_mode;
    let catalog = state.config.iap_catalog.clone();
    tokio::task::spawn_blocking(move || backend.hydrate_catalog(mode, &catalog))
        .await
        .map_err(|e| format!("Store catalog task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn iap_entitlements(
    state: State<'_, PluginState>,
) -> Result<EntitlementSnapshot, String> {
    let backend = std::sync::Arc::clone(&state.entitlement_backend);
    let mode = state.config.entitlements_mode;
    let catalog = state.config.iap_catalog.clone();
    tokio::task::spawn_blocking(move || backend.current_entitlements(mode, &catalog))
        .await
        .map_err(|e| format!("Store entitlement task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn iap_purchase<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    state: State<'_, PluginState>,
    sku_id: String,
) -> Result<EntitlementSnapshot, String> {
    #[cfg(all(target_os = "windows", feature = "winrt-store"))]
    if let Some(ref winrt) = state.winrt_backend {
        let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let app_clone = app.clone();
        winrt.configure_ui_host(
            hwnd,
            std::sync::Arc::new(move |f| {
                app_clone.run_on_main_thread(f).map_err(|e| e.to_string())
            }),
        );
    }
    let _ = (&app, &window);
    let backend = std::sync::Arc::clone(&state.entitlement_backend);
    let mode = state.config.entitlements_mode;
    let catalog = state.config.iap_catalog.clone();
    let clean_sku = sku_id.trim().to_owned();
    tokio::task::spawn_blocking(move || backend.purchase(mode, &catalog, &clean_sku))
        .await
        .map_err(|e| format!("Store purchase task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn iap_restore(state: State<'_, PluginState>) -> Result<EntitlementSnapshot, String> {
    let backend = std::sync::Arc::clone(&state.entitlement_backend);
    let mode = state.config.entitlements_mode;
    let catalog = state.config.iap_catalog.clone();
    tokio::task::spawn_blocking(move || backend.restore(mode, &catalog))
        .await
        .map_err(|e| format!("Store restore task failed: {e}"))?
        .map_err(|e| e.to_string())
}

/// Runs native Direct Desk chat with entitlement enforcement and keychain-only BYOK resolution.
pub async fn execute_character_desk_chat(
    state: &PluginState,
    req: DeskChatRequest,
) -> Result<DeskChatResponse, String> {
    let snapshot = state.current_entitlements()?;
    match req.character_slug.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(slug) => {
            if !snapshot.is_unlocked(slug) {
                return Err(format!(
                    "Character {slug} is in Sample Mode; unlock it before using live inference"
                ));
            }
        }
        None => {
            if snapshot.mode != character_kit_core::entitlements::EntitlementsMode::AlwaysUnlocked
                && snapshot.unlocked_slugs.is_empty()
            {
                return Err(String::from(
                    "Unlock at least one character or the Full Team Pack before calling live inference",
                ));
            }
        }
    }

    desk::preflight_desk_request(&req)?;

    let api_key = match desk::keychain_account_for_provider(req.provider) {
        Some(key_name) => state.secrets.get(&state.config.service_id, key_name).map_err(|e| {
            format!("Configure {key_name} in Settings before calling this provider ({e})")
        })?,
        None => None,
    };

    desk::run_desk_chat(&state.desk_http, &req, api_key.as_deref()).await
}

#[tauri::command]
pub async fn character_desk_chat(
    state: State<'_, PluginState>,
    req: DeskChatRequest,
) -> Result<DeskChatResponse, String> {
    execute_character_desk_chat(&state, req).await
}

#[cfg(feature = "pq-auth")]
fn require_pq_auth_runtime(
    state: &State<'_, PluginState>,
) -> Result<std::sync::Arc<dyn crate::pq_auth::CharacterKitPqAuthApi>, IpcError> {
    state.pq_auth_runtime().ok_or_else(|| {
        IpcError::new(
            "not_configured",
            "Post-quantum auth (PluginConfig.pq_auth) is not configured for this app",
        )
    })
}

#[cfg(feature = "pq-auth")]
async fn run_pq_blocking<T, F>(op: F) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(op)
        .await
        .map_err(|_| IpcError::new("runtime_error", "post-quantum auth task execution failed"))?
}

#[cfg(not(feature = "pq-auth"))]
fn pq_auth_disabled() -> IpcError {
    IpcError::new("feature_disabled", "pq-auth feature is disabled in this build")
}

#[tauri::command]
pub async fn pq_auth_start_login(
    state: State<'_, PluginState>,
) -> Result<SessionSummary, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        let runtime = require_pq_auth_runtime(&state)?;
        run_pq_blocking(move || runtime.pq_auth_start_login()).await
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = state;
        Err(pq_auth_disabled())
    }
}

#[tauri::command]
pub async fn pq_auth_session_status(
    state: State<'_, PluginState>,
) -> Result<SessionSummary, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        let runtime = require_pq_auth_runtime(&state)?;
        run_pq_blocking(move || runtime.pq_auth_session_status()).await
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = state;
        Err(pq_auth_disabled())
    }
}

#[tauri::command]
pub async fn pq_auth_logout(state: State<'_, PluginState>) -> Result<LogoutResponse, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        let runtime = require_pq_auth_runtime(&state)?;
        run_pq_blocking(move || runtime.pq_auth_logout()).await
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = state;
        Err(pq_auth_disabled())
    }
}

#[tauri::command]
pub async fn pq_auth_fetch_authenticated(
    state: State<'_, PluginState>,
    request: AuthenticatedFetchRequest,
) -> Result<AuthenticatedFetchResponse, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        let runtime = require_pq_auth_runtime(&state)?;
        run_pq_blocking(move || runtime.pq_auth_fetch_authenticated(request)).await
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = (state, request);
        Err(pq_auth_disabled())
    }
}

#[tauri::command]
pub async fn pq_passkey_available(state: State<'_, PluginState>) -> Result<bool, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        if let Some(runtime) = state.pq_auth_runtime() {
            return run_pq_blocking(move || Ok(runtime.pq_passkey_available())).await;
        }
        #[cfg(target_os = "ios")]
        if let Some(provider) = state.ios_passkey_provider() {
            return run_pq_blocking(move || Ok(provider.is_available())).await;
        }
        Ok(false)
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = state;
        Ok(false)
    }
}

#[tauri::command]
pub async fn pq_passkey_register(
    state: State<'_, PluginState>,
    options: PublicKeyCredentialCreationOptionsJson,
) -> Result<RegistrationResponseJson, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        if let Some(runtime) = state.pq_auth_runtime() {
            return run_pq_blocking(move || runtime.pq_passkey_register(&options)).await;
        }
        #[cfg(target_os = "ios")]
        if let Some(provider) = state.ios_passkey_provider() {
            return run_pq_blocking(move || {
                character_kit_core::pq_auth::NativePasskeyProvider::register_passkey(
                    provider.as_ref(),
                    &options,
                )
                .map_err(crate::pq_auth::passkey_error_to_ipc)
            })
            .await;
        }
        Err(IpcError::new(
            "not_supported",
            "Native passkey provider is not configured on this platform",
        ))
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = (state, options);
        Err(pq_auth_disabled())
    }
}

#[tauri::command]
pub async fn pq_passkey_authenticate(
    state: State<'_, PluginState>,
    options: PublicKeyCredentialRequestOptionsJson,
) -> Result<AuthenticationResponseJson, IpcError> {
    #[cfg(feature = "pq-auth")]
    {
        if let Some(runtime) = state.pq_auth_runtime() {
            return run_pq_blocking(move || runtime.pq_passkey_authenticate(&options)).await;
        }
        #[cfg(target_os = "ios")]
        if let Some(provider) = state.ios_passkey_provider() {
            return run_pq_blocking(move || {
                character_kit_core::pq_auth::NativePasskeyProvider::authenticate_passkey(
                    provider.as_ref(),
                    &options,
                )
                .map_err(crate::pq_auth::passkey_error_to_ipc)
            })
            .await;
        }
        Err(IpcError::new(
            "not_supported",
            "Native passkey provider is not configured on this platform",
        ))
    }
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = (state, options);
        Err(pq_auth_disabled())
    }
}

#[cfg(test)]
mod tests {
    use character_kit_core::{
        approval::ApprovalGate,
        bundle::{Module, sha256_hex},
    };
    use serde_json::Value;

    use super::*;

    fn test_bundle(metadata: Value) -> Bundle {
        let worker = b"export default { fetch() { return new Response('ok'); } };";
        let mut bundle = Bundle {
            main_module: String::from("index.mjs"),
            modules: vec![Module {
                name: String::from("index.mjs"),
                content_type: String::from("application/javascript+module"),
                content_base64: String::from(
                    "ZXhwb3J0IGRlZmF1bHQgeyBmZXRjaCgpIHsgcmV0dXJuIG5ldyBSZXNwb25zZSgnb2snKTsgfSB9Ow==",
                ),
                sha256: sha256_hex(worker),
            }],
            metadata,
            migrations: Vec::new(),
            manifest_sha256: String::new(),
        };
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();
        bundle
    }

    #[test]
    fn cf_deploy_request_deserializes_workers_ai_binding_and_validates() {
        let req: CfDeployRequest = serde_json::from_str(
            r#"{
                "scriptName": "my-worker",
                "workersAiBinding": "AI"
            }"#,
        )
        .unwrap();
        assert_eq!(req.workers_ai_binding.as_deref(), Some("AI"));

        let default_req: CfDeployRequest =
            serde_json::from_str(r#"{"scriptName": "my-worker"}"#).unwrap();
        assert_eq!(default_req.workers_ai_binding, None);

        let bundle_no_ai = test_bundle(json!({}));
        assert_eq!(
            resolve_workers_ai_binding(&bundle_no_ai, req.workers_ai_binding.as_deref()).unwrap(),
            Some(String::from("AI"))
        );

        let err = resolve_workers_ai_binding(&bundle_no_ai, Some("bad-binding-name")).unwrap_err();
        assert!(err.contains("Invalid Worker binding name"));

        let bundle_with_ai = test_bundle(json!({ "ai": { "binding": "BUNDLE_AI" } }));
        assert_eq!(
            resolve_workers_ai_binding(&bundle_with_ai, None).unwrap(),
            Some(String::from("BUNDLE_AI"))
        );
        assert_eq!(
            resolve_workers_ai_binding(&bundle_with_ai, Some(" OVERRIDE_AI ")).unwrap(),
            Some(String::from("OVERRIDE_AI"))
        );
    }

    #[test]
    fn cf_deploy_approval_summary_surfaces_workers_ai_binding_and_billing_warning() {
        let bundle = test_bundle(json!({}));
        let mut warnings = Vec::new();
        let summary_with_ai = build_cf_deploy_summary(
            CfDeploySummaryArgs {
                account_id: "0123456789abcdef0123456789abcdef",
                script_name: "my-worker",
                bundle: &bundle,
                replaces_existing_worker: false,
                d1_database_name: None,
                reuses_existing_d1: false,
                workers_ai_binding: Some("AI"),
                artifacts_bindings: &[],
                health_path: "/api/health",
                secret_names: &[],
            },
            &mut warnings,
        );
        assert_eq!(summary_with_ai["workersAiBinding"], "AI");
        assert_eq!(summary_with_ai["warnings"], json!([WORKERS_AI_BILLING_WARNING]));

        // Verify the approval gate digest covers the rendered summary including AI billing note.
        let gate = ApprovalGate::new();
        let pretty = serde_json::to_string_pretty(&summary_with_ai).unwrap();
        let ticket = gate.open(pretty.clone());
        let view = gate.view(&ticket.label).unwrap();
        assert!(view.payload.contains("\"workersAiBinding\": \"AI\""));
        assert!(view.payload.contains("10,000 Neurons/day free"));
        assert_eq!(view.digest, sha256_hex(pretty.as_bytes()));

        let mut no_ai_warnings = Vec::new();
        let summary_no_ai = build_cf_deploy_summary(
            CfDeploySummaryArgs {
                account_id: "0123456789abcdef0123456789abcdef",
                script_name: "my-worker",
                bundle: &bundle,
                replaces_existing_worker: false,
                d1_database_name: None,
                reuses_existing_d1: false,
                workers_ai_binding: None,
                artifacts_bindings: &[],
                health_path: "/api/health",
                secret_names: &[],
            },
            &mut no_ai_warnings,
        );
        assert_eq!(summary_no_ai["workersAiBinding"], Value::Null);
        assert_eq!(summary_no_ai["warnings"], json!([]));

        let res = CfDeployResult {
            account_id: String::from("0123456789abcdef0123456789abcdef"),
            script_name: String::from("my-worker"),
            worker_url: String::from("https://my-worker.example.workers.dev"),
            d1_id: None,
            workers_ai_binding: Some(String::from("AI")),
            artifacts_bindings: Vec::new(),
            applied_secrets: Vec::new(),
        };
        let res_json: Value = serde_json::to_value(res).unwrap();
        assert_eq!(res_json["workersAiBinding"], "AI");
    }

    #[test]
    fn resolve_bundle_raw_supports_multi_bundle_keys_and_fallback() {
        let mut cfg = crate::config::PluginConfig::new("Sample Multi", "org.example.multi");
        cfg.bundle_json = Some(String::from("default-bundle"));
        cfg.bundles.insert(String::from("legallas"), String::from("legallas-bundle"));

        assert_eq!(resolve_bundle_raw(&cfg, None).unwrap(), "default-bundle");
        assert_eq!(resolve_bundle_raw(&cfg, Some(" legallas ")).unwrap(), "legallas-bundle");
        assert!(
            resolve_bundle_raw(&cfg, Some("missing"))
                .unwrap_err()
                .contains("Unknown Worker bundle key")
        );
    }

    #[test]
    fn execute_character_desk_chat_enforces_entitlements_including_none_slug_and_runs_mock_ollama()
    {
        use character_kit_core::{
            desk::{DeskMessage, DeskProvider, DeskRole},
            entitlements::{EntitlementsMode, MemoryEntitlementBackend, SkuKind},
            secrets::MemoryStore,
        };
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let mut cfg = crate::config::PluginConfig::new("Sample Desk", "org.example.desk");
        cfg.entitlements_mode = EntitlementsMode::SampleOnly;
        cfg.iap_catalog = vec![SkuEntry {
            id: String::from("org.example.desk.legallas"),
            title: String::from("Legallas"),
            kind: SkuKind::Character,
            unlocks: vec![String::from("legallas")],
            price_label: Some(String::from("$99.99")),
        }];

        let locked_state = PluginState::with_backends(
            cfg.clone(),
            Arc::new(MemoryStore::new()),
            Arc::new(MemoryEntitlementBackend::default()),
        )
        .unwrap();

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            // Locked slug AND omitted slug must both fail closed in SampleOnly mode.
            for slug in [Some(String::from("legallas")), None] {
                let err = execute_character_desk_chat(
                    &locked_state,
                    DeskChatRequest {
                        provider: DeskProvider::OllamaLocal,
                        model: String::from("llama3.2"),
                        messages: vec![DeskMessage {
                            role: DeskRole::User,
                            content: String::from("Hi"),
                        }],
                        system_prompt: None,
                        character_slug: slug,
                        cloud_consent_granted: false,
                        ollama_base_url: None,
                    },
                )
                .await
                .unwrap_err();
                assert!(err.contains("Sample Mode") || err.contains("Unlock"));
            }

            // AlwaysUnlocked passes and hits local loopback Ollama mock.
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let _ = sock.read(&mut buf).await.unwrap();
                let body = r#"{"message":{"role":"assistant","content":"Unlocked reply."}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            });

            cfg.entitlements_mode = EntitlementsMode::AlwaysUnlocked;
            let unlocked_state = PluginState::with_backends(
                cfg,
                Arc::new(MemoryStore::new()),
                Arc::new(MemoryEntitlementBackend::default()),
            )
            .unwrap();
            let reply = execute_character_desk_chat(
                &unlocked_state,
                DeskChatRequest {
                    provider: DeskProvider::OllamaLocal,
                    model: String::from("qwen3:8b"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hello"),
                    }],
                    system_prompt: None,
                    character_slug: None,
                    cloud_consent_granted: false,
                    ollama_base_url: Some(format!("http://{addr}")),
                },
            )
            .await
            .unwrap();
            assert_eq!(reply.reply, "Unlocked reply.");
            srv.await.unwrap();
        });
    }

    #[test]
    fn execute_character_desk_chat_scopes_full_team_to_catalog_slugs_in_store_mode() {
        use character_kit_core::{
            desk::{DeskMessage, DeskProvider, DeskRole},
            entitlements::{
                EntitlementBackend, EntitlementsMode, MemoryEntitlementBackend, SkuKind,
            },
            secrets::MemoryStore,
        };
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let mut cfg = crate::config::PluginConfig::new("Sample Desk", "org.example.desk");
        cfg.entitlements_mode = EntitlementsMode::StoreKit2;
        cfg.iap_catalog = vec![
            SkuEntry {
                id: String::from("org.example.desk.legallas"),
                title: String::from("Legallas"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("legallas")],
                price_label: Some(String::from("$99.99")),
            },
            SkuEntry {
                id: String::from("org.example.desk.full_team"),
                title: String::from("Full Team"),
                kind: SkuKind::Bundle,
                unlocks: vec![String::from("legallas")],
                price_label: Some(String::from("$499.99")),
            },
        ];

        let backend = Arc::new(MemoryEntitlementBackend::default());
        let snap = backend
            .purchase(EntitlementsMode::StoreKit2, &cfg.iap_catalog, "org.example.desk.full_team")
            .unwrap();
        assert!(snap.full_team);

        let state = PluginState::with_backends(cfg, Arc::new(MemoryStore::new()), backend).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            // Uncataloged slug must stay in Sample Mode even when full_team is true.
            let err = execute_character_desk_chat(
                &state,
                DeskChatRequest {
                    provider: DeskProvider::OllamaLocal,
                    model: String::from("qwen3:8b"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hello"),
                    }],
                    system_prompt: None,
                    character_slug: Some(String::from("magelin")),
                    cloud_consent_granted: false,
                    ollama_base_url: None,
                },
            )
            .await
            .unwrap_err();
            assert!(err.contains("is in Sample Mode"), "unexpected error: {err}");

            // Cataloged slug passes and reaches loopback Ollama mock.
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let _ = sock.read(&mut buf).await.unwrap();
                let body = r#"{"message":{"role":"assistant","content":"Cataloged reply."}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            });

            let reply = execute_character_desk_chat(
                &state,
                DeskChatRequest {
                    provider: DeskProvider::OllamaLocal,
                    model: String::from("qwen3:8b"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hello"),
                    }],
                    system_prompt: None,
                    character_slug: Some(String::from("legallas")),
                    cloud_consent_granted: false,
                    ollama_base_url: Some(format!("http://{addr}")),
                },
            )
            .await
            .unwrap();
            assert_eq!(reply.reply, "Cataloged reply.");
            srv.await.unwrap();
        });
    }

    #[test]
    fn write_mobile_download_unique_never_overwrites_existing_files() {
        let dir = std::env::temp_dir().join(format!(
            "ck-mobile-dl-{}",
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let first = write_mobile_download_unique(&dir, "pack.zip", b"first").unwrap();
        let second = write_mobile_download_unique(&dir, "pack.zip", b"second").unwrap();
        assert_eq!(first.file_name().and_then(|n| n.to_str()), Some("pack.zip"));
        assert_eq!(second.file_name().and_then(|n| n.to_str()), Some("pack-1.zip"));
        assert_eq!(std::fs::read(&first).unwrap(), b"first");
        assert_eq!(std::fs::read(&second).unwrap(), b"second");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_artifacts_bindings_and_deploy_summary_validate_and_include_bindings() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        use character_kit_core::bundle::{Module, sha256_hex};

        let bytes = b"export default { fetch() { return new Response('ok'); } };";
        let mut bundle = Bundle {
            main_module: String::from("index.mjs"),
            modules: vec![Module {
                name: String::from("index.mjs"),
                content_type: String::from("application/javascript+module"),
                content_base64: STANDARD.encode(bytes),
                sha256: sha256_hex(bytes),
            }],
            metadata: json!({
                "compatibility_date": "2026-12-01",
                "artifacts": [{ "binding": "ARTIFACTS", "namespace": "hero-vault" }],
            }),
            migrations: Vec::new(),
            manifest_sha256: String::new(),
        };
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();
        bundle.verify().unwrap();

        let resolved = resolve_artifacts_bindings(
            &bundle,
            &[bundle::ArtifactsBinding {
                name: String::from("SECONDARY"),
                namespace: String::from("notes_v1"),
            }],
        )
        .unwrap();
        assert_eq!(resolved.len(), 2);

        let mut warnings = Vec::new();
        let summary = build_cf_deploy_summary(
            CfDeploySummaryArgs {
                account_id: "0123456789abcdef0123456789abcdef",
                script_name: "hero-worker",
                bundle: &bundle,
                replaces_existing_worker: false,
                d1_database_name: None,
                reuses_existing_d1: false,
                workers_ai_binding: None,
                artifacts_bindings: &resolved,
                health_path: "/api/health",
                secret_names: &[],
            },
            &mut warnings,
        );
        assert_eq!(summary["artifactsBindings"].as_array().unwrap().len(), 2);
        assert_eq!(summary["artifactsBindings"][0]["name"], "ARTIFACTS");
        assert_eq!(summary["artifactsBindings"][0]["namespace"], "hero-vault");

        assert!(
            resolve_artifacts_bindings(
                &bundle,
                &[bundle::ArtifactsBinding {
                    name: String::from("ARTIFACTS"),
                    namespace: String::from("other-ns"),
                }],
            )
            .is_err()
        );
        assert!(
            resolve_artifacts_bindings(
                &bundle,
                &[bundle::ArtifactsBinding {
                    name: String::from("BAD"),
                    namespace: String::from("a"),
                }],
            )
            .is_err()
        );
    }
}
