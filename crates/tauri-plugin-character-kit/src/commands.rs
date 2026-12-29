//! Shared 44-command native Tauri interface enforcing custody, approval digests, IAP gates, and allowlists.

use std::time::Duration;

#[cfg(feature = "pq-auth")]
use character_kit_core::pq_auth::{
    AuthenticationResponseJson, PublicKeyCredentialCreationOptionsJson,
    PublicKeyCredentialRequestOptionsJson, RegistrationResponseJson, SessionSummary,
};
use character_kit_core::{
    approval::ApprovalView,
    bundle::{self, Bundle},
    cloudflare,
    desk::{self, DeskChatRequest, DeskChatResponse},
    entitlements::{EntitlementSnapshot, SkuEntry},
    files,
    github::{self, PollStage, PollStatus, PublicDevicePrompt},
    huggingface,
    net::{self, AuditFetchResult, HttpBridgeRequest, HttpBridgeResponse},
    oauth::{self, Flow},
    state::StateStore,
};
#[cfg(feature = "pq-auth")]
use pq_auth_tauri::{
    AuthenticatedFetchRequest, AuthenticatedFetchResponse, IpcError, LogoutResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};
#[cfg(desktop)]
use tauri_plugin_dialog::{Dialog, DialogExt};
use tauri_plugin_opener::{Opener, OpenerExt};
use zeroize::Zeroizing;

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
    pub kv_namespaces: Vec<cloudflare::RoomKvSpec>,
    #[serde(default)]
    pub attachment: Option<cloudflare::WorkerAttachment>,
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
    #[serde(default)]
    pub kv_namespaces: Vec<cloudflare::ProvisionedKv>,
    #[serde(default)]
    pub attachment: Option<cloudflare::AttachedTarget>,
    pub workers_ai_binding: Option<String>,
    pub artifacts_bindings: Vec<bundle::ArtifactsBinding>,
    pub applied_secrets: Vec<String>,
}

/// Per-worker request payload inside [`CfRoomDeployRequest`].
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfRoomWorkerRequest {
    pub script_name: String,
    #[serde(default)]
    pub bundle_key: Option<String>,
    #[serde(default)]
    pub bind_d1: bool,
    #[serde(default)]
    pub kv_binding_names: Vec<String>,
    #[serde(default)]
    pub workers_ai_binding: Option<String>,
    #[serde(default)]
    pub artifacts_bindings: Vec<bundle::ArtifactsBinding>,
    #[serde(default)]
    pub attachment: Option<cloudflare::WorkerAttachment>,
    #[serde(default)]
    pub enable_workers_dev: bool,
    #[serde(default)]
    pub health_path: Option<String>,
    #[serde(default)]
    pub skip_health_check: bool,
    #[serde(default)]
    pub secret_keys: Vec<String>,
    #[serde(default)]
    pub generated_secrets: Option<Vec<cloudflare::RoomSecretKind>>,
    #[serde(default)]
    pub adding_crons: usize,
}

/// Optional `pq-auth-tauri v0.2.0` seam configured natively from minted room keys.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomPqAuthSeamRequest {
    pub client_id: String,
    #[serde(default)]
    pub issuer: Option<String>,
    #[serde(default)]
    pub authorize_url: Option<String>,
    #[serde(default)]
    pub token_url: Option<String>,
    #[serde(default)]
    pub audience: Option<String>,
    #[serde(default)]
    pub allowed_origins: Vec<String>,
    #[serde(default)]
    pub mobile_callback: Option<character_kit_core::pq_auth::MobileAuthCallback>,
    #[serde(default)]
    pub prefers_ephemeral_session: bool,
    #[serde(default)]
    pub passkey_rp_id: Option<String>,
}

/// Request payload for `cf_deploy_room` (`web` + `mcp` + optional `backup`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfRoomDeployRequest {
    pub account_id: Option<String>,
    pub subdomain: Option<String>,
    #[serde(default)]
    pub d1_name: Option<String>,
    #[serde(default)]
    pub kv_namespaces: Vec<cloudflare::RoomKvSpec>,
    #[serde(default)]
    pub r2_buckets: Vec<String>,
    pub web: CfRoomWorkerRequest,
    pub mcp: CfRoomWorkerRequest,
    #[serde(default)]
    pub backup: Option<CfRoomWorkerRequest>,
    #[serde(default = "default_true")]
    pub mint_pq_secrets: bool,
    #[serde(default)]
    pub rotate_pq_secrets: bool,
    #[serde(default)]
    pub signing_kid: Option<String>,
    #[serde(default)]
    pub kem_kid: Option<String>,
    #[serde(default)]
    pub pq_auth_seam: Option<RoomPqAuthSeamRequest>,
}

const fn default_true() -> bool {
    true
}

/// Web-safe result returned by `cf_deploy_room` (contains zero secret values).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfRoomDeployResult {
    #[serde(flatten)]
    pub outcome: cloudflare::RoomDeployOutcome,
    pub pq_auth_configured: bool,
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
    kv_namespaces: &'a [cloudflare::RoomKvSpec],
    attachment: Option<&'a cloudflare::WorkerAttachment>,
    enables_workers_dev: bool,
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
        "kvNamespaces": args.kv_namespaces,
        "attachment": args.attachment,
        "enablesWorkersDev": args.enables_workers_dev,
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
    let mut validated_kvs = Vec::with_capacity(req.kv_namespaces.len());
    let mut placeholder_kvs = Vec::with_capacity(req.kv_namespaces.len());
    for spec in &req.kv_namespaces {
        let binding = bundle::validate_worker_binding_name(&spec.binding)
            .map_err(|e| e.to_string())?
            .to_owned();
        let title =
            cloudflare::validate_kv_namespace_title(&spec.title).map_err(|e| e.to_string())?;
        if validated_kvs.iter().any(|k: &cloudflare::RoomKvSpec| k.binding == binding) {
            return Err(format!("Duplicate KV namespace binding: {binding}"));
        }
        placeholder_kvs.push(bundle::KvBinding {
            name: binding.clone(),
            namespace_id: String::from("00000000000000000000000000000000"),
        });
        validated_kvs.push(cloudflare::RoomKvSpec { binding, title });
    }
    let (validated_attachment, host_for_zone) =
        cloudflare::normalize_attachment(req.attachment.as_ref()).map_err(|e| e.to_string())?;
    let explicit_zone = match validated_attachment.as_ref() {
        Some(cloudflare::WorkerAttachment::CustomDomain { zone_id, .. })
        | Some(cloudflare::WorkerAttachment::Route { zone_id, .. }) => zone_id.clone(),
        None => None,
    };
    let resolved_zone_id = match (explicit_zone, host_for_zone) {
        (Some(z), _) => Some(z),
        (None, Some(host)) => Some(
            api.find_zone_for_hostname(&acct, &host)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("No Cloudflare zone matched hostname {host}"))?
                .id,
        ),
        (None, None) => None,
    };
    let needs_workers_dev = match validated_attachment.as_ref() {
        Some(cloudflare::WorkerAttachment::CustomDomain { .. }) => false,
        Some(cloudflare::WorkerAttachment::Route { pattern, .. }) => {
            !cloudflare::route_covers_path(pattern, &health_path)
        }
        None => true,
    };
    if needs_workers_dev {
        api.workers_subdomain(&acct).await.map_err(|e| e.to_string())?;
    }
    // Pre-validate upload metadata and multipart body before requesting approval or creating D1/KV.
    bundle
        .form_with(&bundle::UploadBindings {
            database_id: clean_d1_name.as_ref().map(|_| "00000000-0000-4000-8000-000000000000"),
            ai_binding: effective_ai_binding.as_deref(),
            artifacts_bindings: &effective_artifacts_bindings,
            kv_bindings: &placeholder_kvs,
        })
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
            kv_namespaces: &validated_kvs,
            attachment: validated_attachment.as_ref(),
            enables_workers_dev: needs_workers_dev,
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

    let mut provisioned_kvs = Vec::with_capacity(validated_kvs.len());
    let mut kv_bindings = Vec::with_capacity(validated_kvs.len());
    for spec in &validated_kvs {
        let ns = api.ensure_kv_namespace(&acct, &spec.title).await.map_err(|e| e.to_string())?;
        kv_bindings
            .push(bundle::KvBinding { name: spec.binding.clone(), namespace_id: ns.id.clone() });
        provisioned_kvs.push(cloudflare::ProvisionedKv {
            binding: spec.binding.clone(),
            title: ns.title,
            id: ns.id,
        });
    }

    let (content_type, body) = bundle
        .form_with(&bundle::UploadBindings {
            database_id: d1_id.as_deref(),
            ai_binding: effective_ai_binding.as_deref(),
            artifacts_bindings: &effective_artifacts_bindings,
            kv_bindings: &kv_bindings,
        })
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

    let attached = match validated_attachment {
        Some(cloudflare::WorkerAttachment::CustomDomain { hostname, environment, .. }) => {
            let dom = api
                .attach_custom_domain(
                    &acct,
                    &clean_script,
                    &hostname,
                    resolved_zone_id.as_deref(),
                    environment.as_deref(),
                )
                .await
                .map_err(|e| cloudflare::half_done("custom-domain")(e).to_string())?;
            Some(cloudflare::AttachedTarget::CustomDomain(dom))
        }
        Some(cloudflare::WorkerAttachment::Route { pattern, .. }) => {
            let route = api
                .ensure_worker_route(&acct, resolved_zone_id.as_deref(), &pattern, &clean_script)
                .await
                .map_err(|e| cloudflare::half_done("route")(e).to_string())?;
            Some(cloudflare::AttachedTarget::Route(route))
        }
        None => None,
    };

    let (worker_url, health_origin) = match attached.as_ref() {
        Some(cloudflare::AttachedTarget::CustomDomain(dom)) => {
            let url = format!("https://{}", dom.hostname);
            (url.clone(), url)
        }
        Some(cloudflare::AttachedTarget::Route(rt)) => {
            let public_url = cloudflare::route_url_if_non_wildcard(&rt.pattern);
            let probe_origin = if cloudflare::route_covers_path(&rt.pattern, &health_path) {
                cloudflare::route_origin_if_non_wildcard(&rt.pattern)
            } else {
                None
            };
            if let (Some(pub_u), Some(origin)) = (public_url, probe_origin) {
                (pub_u, origin)
            } else {
                let fallback = api
                    .enable_subdomain(&acct, &clean_script)
                    .await
                    .map_err(|e| cloudflare::half_done("address")(e).to_string())?;
                (
                    cloudflare::route_url_if_non_wildcard(&rt.pattern)
                        .unwrap_or_else(|| fallback.clone()),
                    fallback,
                )
            }
        }
        None => {
            let url = api
                .enable_subdomain(&acct, &clean_script)
                .await
                .map_err(|e| cloudflare::half_done("address")(e).to_string())?;
            (url.clone(), url)
        }
    };

    cloudflare::wait_for_health(
        &state.http,
        &health_origin,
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
        kv_namespaces: provisioned_kvs,
        attachment: attached,
        workers_ai_binding: effective_ai_binding,
        artifacts_bindings: effective_artifacts_bindings,
        applied_secrets,
    })
}

fn worker_has_https_url(req: &CfRoomWorkerRequest) -> bool {
    if req.enable_workers_dev {
        return true;
    }
    match req.attachment.as_ref() {
        Some(cloudflare::WorkerAttachment::CustomDomain { .. }) => true,
        Some(cloudflare::WorkerAttachment::Route { pattern, .. }) => {
            cloudflare::route_url_if_non_wildcard(pattern).is_some()
        }
        None => false,
    }
}

fn validate_pq_auth_seam_preflight(
    seam: &RoomPqAuthSeamRequest,
    mint_pq_secrets: bool,
    web_has_url: bool,
    require_ios_mobile_callback: bool,
) -> Result<(), String> {
    #[cfg(not(feature = "pq-auth"))]
    {
        let _ = (seam, mint_pq_secrets, web_has_url, require_ios_mobile_callback);
        Err(String::from(
            "Enable the pq-auth feature on tauri-plugin-character-kit to configure pq-auth-tauri",
        ))
    }
    #[cfg(feature = "pq-auth")]
    {
        if !mint_pq_secrets {
            return Err(String::from(
                "pqAuthSeam requires mintPqSecrets to be true so ML-DSA-65 verification keys are minted natively",
            ));
        }
        if seam.client_id.trim().is_empty() {
            return Err(String::from("pqAuthSeam.clientId cannot be empty"));
        }
        if seam.issuer.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none() && !web_has_url
        {
            return Err(String::from(
                "pqAuthSeam requires an explicit issuer URL or a web worker with a reachable HTTPS URL",
            ));
        }
        if require_ios_mobile_callback && seam.mobile_callback.is_none() {
            return Err(String::from(
                "pqAuthSeam.mobileCallback is required on iOS for ASWebAuthenticationSession",
            ));
        }
        if let Some(ref callback) = seam.mobile_callback {
            callback.validate()?;
        }
        if let Some(ref rp_id) = seam.passkey_rp_id {
            character_kit_core::pq_auth::validate_rp_id(rp_id.trim()).map_err(|e| e.to_string())?;
        }
        let dummy_issuer = seam
            .issuer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://placeholder.example.invalid");
        let dummy_auth = seam
            .authorize_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://placeholder.example.invalid/authorize");
        let dummy_token = seam
            .token_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://placeholder.example.invalid/token");
        let dummy_aud = seam
            .audience
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://placeholder.example.invalid");
        character_kit_core::pq_auth::SessionConfig::new(
            dummy_issuer,
            dummy_auth,
            dummy_token,
            seam.client_id.trim(),
            dummy_aud,
        )
        .validate()
        .map_err(|e| e.to_string())?;
        for (label, maybe_url) in [
            ("issuer", seam.issuer.as_deref()),
            ("authorizeUrl", seam.authorize_url.as_deref()),
            ("tokenUrl", seam.token_url.as_deref()),
        ] {
            if let Some(raw) = maybe_url {
                let parsed = url::Url::parse(raw.trim())
                    .map_err(|_| format!("pqAuthSeam.{label} is malformed"))?;
                if parsed.scheme() != "https"
                    || parsed.host_str().is_none_or(str::is_empty)
                    || !parsed.username().is_empty()
                    || parsed.password().is_some()
                    || parsed.fragment().is_some()
                {
                    return Err(format!(
                        "pqAuthSeam.{label} must be an https:// URL without credentials or fragments"
                    ));
                }
            }
        }
        for origin in &seam.allowed_origins {
            let parsed = url::Url::parse(origin.trim())
                .map_err(|_| format!("invalid pqAuthSeam.allowedOrigins entry: {origin}"))?;
            if parsed.scheme() != "https"
                || parsed.host_str().is_none_or(str::is_empty)
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || (parsed.path() != "/" && !parsed.path().is_empty())
                || parsed.query().is_some()
                || parsed.fragment().is_some()
                || origin.contains('*')
            {
                return Err(format!(
                    "pqAuthSeam.allowedOrigins entry must be a bare https:// origin: {origin}"
                ));
            }
        }
        Ok(())
    }
}

#[cfg(feature = "pq-auth")]
fn bare_https_origin(raw: &str) -> Option<String> {
    let parsed = url::Url::parse(raw.trim()).ok()?;
    if parsed.scheme() != "https" || parsed.host_str().is_none_or(str::is_empty) {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

#[cfg(feature = "pq-auth")]
fn build_pq_auth_config_from_room(
    seam: &RoomPqAuthSeamRequest,
    minted: &cloudflare::RoomSecretBundle,
    outcome: &cloudflare::RoomDeployOutcome,
) -> Result<character_kit_core::pq_auth::PqAuthConfig, String> {
    let issuer = seam
        .issuer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(outcome.web.worker_url.as_deref())
        .ok_or_else(|| String::from("Web worker has no HTTPS URL for pqAuthSeam"))?
        .trim_end_matches('/');
    let authorize_url = seam
        .authorize_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("{issuer}/authorize"));
    let token_url = seam
        .token_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("{issuer}/token"));
    let audience = seam
        .audience
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(outcome.mcp.worker_url.as_deref())
        .unwrap_or(issuer);

    let mut allowed_origins = seam.allowed_origins.clone();
    if allowed_origins.is_empty() {
        if let Some(origin) = outcome.web.worker_url.as_deref().and_then(bare_https_origin) {
            allowed_origins.push(origin);
        } else if let Some(origin) = bare_https_origin(issuer) {
            allowed_origins.push(origin);
        }
        if let Some(mcp_url) = outcome.mcp.worker_url.as_deref()
            && let Some(origin) = bare_https_origin(mcp_url)
            && !allowed_origins.contains(&origin)
        {
            allowed_origins.push(origin);
        }
    }

    let session = character_kit_core::pq_auth::SessionConfig::new(
        issuer,
        authorize_url,
        token_url,
        seam.client_id.trim(),
        audience,
    );
    minted
        .build_pq_auth_config(
            session,
            allowed_origins,
            seam.mobile_callback.clone(),
            seam.prefers_ephemeral_session,
            seam.passkey_rp_id.clone(),
        )
        .map_err(|e| e.to_string())
}

fn load_room_worker_secrets(
    state: &PluginState,
    secret_keys: &[String],
) -> Result<Vec<(String, Zeroizing<String>)>, String> {
    let mut pairs = Vec::with_capacity(secret_keys.len());
    for key in secret_keys {
        cloudflare::validate_secret_name(key).map_err(|e| e.to_string())?;
        let val = state
            .secrets
            .get(&state.config.service_id, key)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Secret {key} is not set yet"))?;
        pairs.push((key.clone(), Zeroizing::new(val)));
    }
    Ok(pairs)
}

#[tauri::command]
pub async fn cf_deploy_room<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: CfRoomDeployRequest,
) -> Result<CfRoomDeployResult, String> {
    if let Some(ref seam) = req.pq_auth_seam {
        validate_pq_auth_seam_preflight(
            seam,
            req.mint_pq_secrets,
            worker_has_https_url(&req.web),
            cfg!(target_os = "ios"),
        )?;
        #[cfg(all(target_os = "ios", feature = "pq-auth"))]
        if state.ios_channel().is_none() {
            return Err(String::from(
                "iOS pqAuthSeam requires the pq-auth-tauri Swift plugin channel",
            ));
        }
    }

    let web_bundle =
        Bundle::from_json(resolve_bundle_raw(&state.config, req.web.bundle_key.as_deref())?)
            .map_err(|e| e.to_string())?;
    let mcp_bundle =
        Bundle::from_json(resolve_bundle_raw(&state.config, req.mcp.bundle_key.as_deref())?)
            .map_err(|e| e.to_string())?;
    let backup_bundle = match req.backup.as_ref() {
        Some(b) => Some(
            Bundle::from_json(resolve_bundle_raw(&state.config, b.bundle_key.as_deref())?)
                .map_err(|e| e.to_string())?,
        ),
        None => None,
    };

    let web_secrets = load_room_worker_secrets(&state, &req.web.secret_keys)?;
    let mcp_secrets = load_room_worker_secrets(&state, &req.mcp.secret_keys)?;
    let backup_secrets = match req.backup.as_ref() {
        Some(b) => load_room_worker_secrets(&state, &b.secret_keys)?,
        None => Vec::new(),
    };

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    let acct = match req.account_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => cloudflare::validate_account_id(id).map_err(|e| e.to_string())?.to_owned(),
        None => {
            api.account_for_subdomain(req.subdomain.as_deref()).await.map_err(|e| e.to_string())?
        }
    };

    let backup_plan = match (req.backup.as_ref(), backup_bundle.as_ref()) {
        (Some(b), Some(bundle)) => Some(cloudflare::RoomWorkerPlan {
            role: cloudflare::RoomWorkerRole::Backup,
            script_name: b.script_name.clone(),
            bundle,
            bind_d1: b.bind_d1,
            kv_binding_names: b.kv_binding_names.clone(),
            workers_ai_binding: b.workers_ai_binding.clone(),
            artifacts_bindings: b.artifacts_bindings.clone(),
            attachment: b.attachment.clone(),
            enable_workers_dev: b.enable_workers_dev,
            health_path: b.health_path.clone(),
            skip_health_check: b.skip_health_check,
            extra_secrets: backup_secrets,
            generated_secrets: b.generated_secrets.clone(),
            adding_crons: b.adding_crons,
        }),
        _ => None,
    };

    let plan = cloudflare::RoomDeployPlan {
        account_id: acct,
        d1_name: req.d1_name,
        kv_namespaces: req.kv_namespaces,
        r2_buckets: req.r2_buckets,
        web: cloudflare::RoomWorkerPlan {
            role: cloudflare::RoomWorkerRole::Web,
            script_name: req.web.script_name,
            bundle: &web_bundle,
            bind_d1: req.web.bind_d1,
            kv_binding_names: req.web.kv_binding_names,
            workers_ai_binding: req.web.workers_ai_binding,
            artifacts_bindings: req.web.artifacts_bindings,
            attachment: req.web.attachment,
            enable_workers_dev: req.web.enable_workers_dev,
            health_path: req.web.health_path,
            skip_health_check: req.web.skip_health_check,
            extra_secrets: web_secrets,
            generated_secrets: req.web.generated_secrets,
            adding_crons: req.web.adding_crons,
        },
        mcp: cloudflare::RoomWorkerPlan {
            role: cloudflare::RoomWorkerRole::Mcp,
            script_name: req.mcp.script_name,
            bundle: &mcp_bundle,
            bind_d1: req.mcp.bind_d1,
            kv_binding_names: req.mcp.kv_binding_names,
            workers_ai_binding: req.mcp.workers_ai_binding,
            artifacts_bindings: req.mcp.artifacts_bindings,
            attachment: req.mcp.attachment,
            enable_workers_dev: req.mcp.enable_workers_dev,
            health_path: req.mcp.health_path,
            skip_health_check: req.mcp.skip_health_check,
            extra_secrets: mcp_secrets,
            generated_secrets: req.mcp.generated_secrets,
            adding_crons: req.mcp.adding_crons,
        },
        backup: backup_plan,
        mint_pq_secrets: req.mint_pq_secrets,
        rotate_pq_secrets: req.rotate_pq_secrets,
        signing_kid: req.signing_kid,
        kem_kid: req.kem_kid,
        health_tries: HEALTH_WAIT_TRIES,
        health_gap: HEALTH_WAIT_GAP,
    };

    let mut prepared =
        cloudflare::preflight_room_deploy(&api, &plan).await.map_err(|e| e.to_string())?;
    if req.pq_auth_seam.is_some() && !prepared.will_mint_pq_secrets() {
        return Err(String::from(
            "Cannot configure pqAuthSeam while preserving existing room PQ secrets; pass rotatePqSecrets: true to rotate and wire a new runtime",
        ));
    }
    if req.pq_auth_seam.is_some() && !prepared.web_generates_signing_seed() {
        return Err(String::from(
            "pqAuthSeam requires web generatedSecrets to include PQ_SIGNING_SEED_V2",
        ));
    }
    if let Some(obj) = prepared.summary.as_object_mut() {
        let seam_summary = req.pq_auth_seam.as_ref().map(|s| {
            json!({
                "clientId": s.client_id.trim(),
                "issuer": s.issuer.as_deref(),
                "authorizeUrl": s.authorize_url.as_deref(),
                "tokenUrl": s.token_url.as_deref(),
                "audience": s.audience.as_deref(),
                "allowedOrigins": s.allowed_origins,
                "prefersEphemeralSession": s.prefers_ephemeral_session,
                "passkeyRpId": s.passkey_rp_id.as_deref(),
                "mobileCallback": s.mobile_callback,
            })
        });
        obj.insert(
            String::from("pqAuthSeamConfigured"),
            serde_json::Value::Bool(req.pq_auth_seam.is_some()),
        );
        obj.insert(String::from("pqAuthSeam"), seam_summary.unwrap_or(serde_json::Value::Null));
    }

    state.request_approval(&app, "Approve Multi-Worker Room Deploy", &prepared.summary).await?;

    let _room_deploy_guard = state.room_deploy_lock.lock().await;
    let fresh_bearer = state.cf_bearer()?;
    let fresh_api = cloudflare::Api::new(&state.http, &fresh_bearer);
    let execution = cloudflare::execute_room_deploy_approved(&fresh_api, prepared)
        .await
        .map_err(|e| e.to_string())?;

    let pq_auth_configured = {
        #[cfg(feature = "pq-auth")]
        {
            if let (Some(seam), Some(minted)) =
                (req.pq_auth_seam.as_ref(), execution.minted_secrets())
            {
                let pq_cfg = build_pq_auth_config_from_room(seam, minted, &execution.outcome)?;
                #[cfg(target_os = "ios")]
                let runtime = crate::pq_auth::build_runtime_for_app(
                    &app,
                    &state.config.service_id,
                    &pq_cfg,
                    state.ios_channel(),
                )?;
                #[cfg(not(target_os = "ios"))]
                let runtime =
                    crate::pq_auth::build_runtime_for_app(&app, &state.config.service_id, &pq_cfg)?;
                state.set_pq_auth_runtime(runtime);
                true
            } else {
                false
            }
        }
        #[cfg(not(feature = "pq-auth"))]
        {
            false
        }
    };

    Ok(CfRoomDeployResult { outcome: execution.outcome, pq_auth_configured })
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

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_auth_start_login(
    state: State<'_, PluginState>,
) -> Result<SessionSummary, IpcError> {
    let runtime = require_pq_auth_runtime(&state)?;
    run_pq_blocking(move || runtime.pq_auth_start_login()).await
}

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_auth_session_status(
    state: State<'_, PluginState>,
) -> Result<SessionSummary, IpcError> {
    let runtime = require_pq_auth_runtime(&state)?;
    run_pq_blocking(move || runtime.pq_auth_session_status()).await
}

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_auth_logout(state: State<'_, PluginState>) -> Result<LogoutResponse, IpcError> {
    let runtime = require_pq_auth_runtime(&state)?;
    run_pq_blocking(move || runtime.pq_auth_logout()).await
}

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_auth_fetch_authenticated(
    state: State<'_, PluginState>,
    request: AuthenticatedFetchRequest,
) -> Result<AuthenticatedFetchResponse, IpcError> {
    let runtime = require_pq_auth_runtime(&state)?;
    run_pq_blocking(move || runtime.pq_auth_fetch_authenticated(request)).await
}

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_passkey_available(state: State<'_, PluginState>) -> Result<bool, IpcError> {
    if let Some(runtime) = state.pq_auth_runtime() {
        return run_pq_blocking(move || Ok(runtime.pq_passkey_available())).await;
    }
    #[cfg(target_os = "ios")]
    if let Some(provider) = state.ios_passkey_provider() {
        return run_pq_blocking(move || Ok(provider.is_available())).await;
    }
    Ok(false)
}

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_passkey_register(
    state: State<'_, PluginState>,
    options: PublicKeyCredentialCreationOptionsJson,
) -> Result<RegistrationResponseJson, IpcError> {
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

#[cfg(feature = "pq-auth")]
#[tauri::command]
pub async fn pq_passkey_authenticate(
    state: State<'_, PluginState>,
    options: PublicKeyCredentialRequestOptionsJson,
) -> Result<AuthenticationResponseJson, IpcError> {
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

/// Structured error returned by `pq_*` commands when compiled without the `pq-auth` feature.
#[cfg(not(feature = "pq-auth"))]
#[derive(Debug, Clone, Serialize)]
pub struct PqDisabledError {
    pub code: &'static str,
    pub message: String,
}

#[cfg(not(feature = "pq-auth"))]
fn pq_feature_disabled_err() -> PqDisabledError {
    PqDisabledError {
        code: "feature_disabled",
        message: String::from(
            "tauri-plugin-character-kit was compiled without the pq-auth feature",
        ),
    }
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_auth_start_login() -> Result<serde_json::Value, PqDisabledError> {
    Err(pq_feature_disabled_err())
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_auth_session_status() -> Result<serde_json::Value, PqDisabledError> {
    Err(pq_feature_disabled_err())
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_auth_logout() -> Result<serde_json::Value, PqDisabledError> {
    Err(pq_feature_disabled_err())
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_auth_fetch_authenticated(
    request: serde_json::Value,
) -> Result<serde_json::Value, PqDisabledError> {
    let _ = request;
    Err(pq_feature_disabled_err())
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_passkey_available() -> Result<bool, PqDisabledError> {
    Ok(false)
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_passkey_register(
    options: serde_json::Value,
) -> Result<serde_json::Value, PqDisabledError> {
    let _ = options;
    Err(pq_feature_disabled_err())
}

#[cfg(not(feature = "pq-auth"))]
#[tauri::command]
pub async fn pq_passkey_authenticate(
    options: serde_json::Value,
) -> Result<serde_json::Value, PqDisabledError> {
    let _ = options;
    Err(pq_feature_disabled_err())
}

#[tauri::command]
pub async fn hf_connect<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<bool, String> {
    if app.try_state::<Opener<R>>().is_none() {
        return Err(String::from("tauri-plugin-opener must be registered on the host app"));
    }
    let provider = state
        .config
        .hf_provider
        .clone()
        .ok_or_else(|| String::from("Hugging Face OAuth provider is not configured"))?;
    let (generation, cancel_rx) = state.hf_slot.begin();
    let flow =
        huggingface::hf_connect_begin(provider, &state.config.app_name).await.map_err(|e| {
            state.hf_slot.cancel();
            connect_err_msg(e)
        })?;
    if let Err(err) = app.opener().open_url(&flow.url, None::<&str>) {
        state.hf_slot.cancel();
        return Err(err.to_string());
    }
    let token = flow
        .finish(&state.hf_http, OAUTH_WAIT_TIMEOUT, cancel_rx)
        .await
        .map_err(connect_err_msg)?;
    let mut guard = state.hf_token.lock().unwrap_or_else(|e| e.into_inner());
    if !state.hf_slot.is_current(generation) {
        return Err(String::from("Hugging Face sign-in was cancelled"));
    }
    state.persist_hf_token(&token)?;
    *guard = Some(token);
    Ok(true)
}

#[tauri::command]
pub async fn hf_disconnect(state: State<'_, PluginState>) -> Result<(), String> {
    state.hf_slot.cancel();
    let (token, clear_res) = {
        let mut guard = state.hf_token.lock().unwrap_or_else(|e| e.into_inner());
        let taken = guard.take();
        let res = state.clear_hf_token();
        (taken, res)
    };
    if let (Some(tok), Some(provider)) = (token, state.config.hf_provider.clone())
        && let Some(bearer) = tok.bearer()
    {
        let _ = oauth::revoke(&state.hf_http, &provider, bearer).await;
    }
    clear_res
}

#[tauri::command]
pub async fn hf_whoami(state: State<'_, PluginState>) -> Result<huggingface::HfWhoami, String> {
    let bearer = state.hf_bearer()?;
    let api = huggingface::HfApi::new(&state.hf_http, &bearer);
    api.whoami().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn hf_check_gated_models(
    state: State<'_, PluginState>,
    model_ids: Vec<String>,
) -> Result<Vec<huggingface::GatedModelCheck>, String> {
    let bearer = state.hf_bearer()?;
    let api = huggingface::HfApi::new(&state.hf_http, &bearer);
    api.check_gated_models(&model_ids).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn hf_create_space<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: huggingface::CreateSpaceRequest,
) -> Result<huggingface::CreatedSpace, String> {
    huggingface::validate_create_space_request(&req).map_err(|e| e.to_string())?;
    let _ = state.hf_bearer()?;
    let summary = huggingface::approval_summary_create_space(&req);
    state.request_approval(&app, "Approve Hugging Face Space Setup", &summary).await?;
    let fresh_bearer = state.hf_bearer()?;
    let api = huggingface::HfApi::new(&state.hf_http, &fresh_bearer);
    api.create_space(&req).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn hf_upload_space<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    req: huggingface::UploadSpaceRequest,
) -> Result<huggingface::UploadedSpaceCommit, String> {
    let bearer = state.hf_bearer()?;
    huggingface::validate_upload_space_request(&req, &bearer).map_err(|e| e.to_string())?;
    let space_private = if req.dry_run {
        None
    } else {
        let api = huggingface::HfApi::new(&state.hf_http, &bearer);
        Some(api.space_info(&req.repo_id).await.map_err(|e| e.to_string())?.private)
    };
    let summary = huggingface::approval_summary_upload_space_with_visibility(&req, space_private);
    state.request_approval(&app, "Approve Hugging Face Space Upload", &summary).await?;
    let fresh_bearer = state.hf_bearer()?;
    let api = huggingface::HfApi::new(&state.hf_http, &fresh_bearer);
    if space_private == Some(true) {
        let current = api.space_info(&req.repo_id).await.map_err(|e| e.to_string())?;
        if !current.private {
            return Err(String::from(
                "Target Space became public during approval; upload cancelled so files are not published unexpectedly",
            ));
        }
    }
    api.upload_space(&req).await.map_err(|e| e.to_string())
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
                kv_namespaces: &[],
                attachment: None,
                enables_workers_dev: true,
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
                kv_namespaces: &[],
                attachment: None,
                enables_workers_dev: true,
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
            kv_namespaces: Vec::new(),
            attachment: None,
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
                kv_namespaces: &[],
                attachment: None,
                enables_workers_dev: true,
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

    #[test]
    fn cf_deploy_room_request_deserializes_validates_seam_and_hides_secrets() {
        let single: CfDeployRequest = serde_json::from_str(
            r#"{
                "scriptName": "room-web",
                "kvNamespaces": [{ "binding": "OAUTH_KV", "title": "room-oauth" }],
                "attachment": { "kind": "custom-domain", "hostname": "room.example.org" }
            }"#,
        )
        .unwrap();
        assert_eq!(single.kv_namespaces.len(), 1);
        assert!(matches!(
            single.attachment,
            Some(cloudflare::WorkerAttachment::CustomDomain { .. })
        ));

        let room: CfRoomDeployRequest = serde_json::from_str(
            r#"{
                "d1Name": "room_db",
                "kvNamespaces": [{ "binding": "OAUTH_KV", "title": "room-oauth" }],
                "web": { "scriptName": "room-web", "bundleKey": "web", "bindD1": true },
                "mcp": { "scriptName": "room-mcp", "bundleKey": "mcp", "bindD1": true, "kvBindingNames": ["OAUTH_KV"] },
                "pqAuthSeam": { "clientId": "org.example.room" }
            }"#,
        )
        .unwrap();
        assert!(room.mint_pq_secrets);
        assert!(!room.rotate_pq_secrets);
        let seam = room.pq_auth_seam.as_ref().unwrap();
        #[cfg(feature = "pq-auth")]
        {
            validate_pq_auth_seam_preflight(seam, true, true, false).unwrap();
            assert!(validate_pq_auth_seam_preflight(seam, false, true, false).is_err());
            assert!(validate_pq_auth_seam_preflight(seam, true, false, false).is_err());
            assert!(validate_pq_auth_seam_preflight(seam, true, true, true).is_err());

            let explicit_issuer_seam = RoomPqAuthSeamRequest {
                client_id: String::from("org.example.room"),
                issuer: Some(String::from("https://auth.example.org")),
                authorize_url: None,
                token_url: None,
                audience: None,
                allowed_origins: Vec::new(),
                mobile_callback: None,
                prefers_ephemeral_session: false,
                passkey_rp_id: None,
            };
            validate_pq_auth_seam_preflight(&explicit_issuer_seam, true, false, false).unwrap();

            let userinfo_origin_seam = RoomPqAuthSeamRequest {
                client_id: String::from("org.example.room"),
                issuer: Some(String::from("https://auth.example.org")),
                authorize_url: None,
                token_url: None,
                audience: None,
                allowed_origins: vec![String::from("https://user:pass@mcp.example.org")],
                mobile_callback: None,
                prefers_ephemeral_session: false,
                passkey_rp_id: None,
            };
            assert!(
                validate_pq_auth_seam_preflight(&userinfo_origin_seam, true, true, false).is_err()
            );

            let bad_seam = RoomPqAuthSeamRequest {
                client_id: String::from("org.example.room"),
                issuer: Some(String::from("http://insecure.example.org")),
                authorize_url: None,
                token_url: None,
                audience: None,
                allowed_origins: Vec::new(),
                mobile_callback: None,
                prefers_ephemeral_session: false,
                passkey_rp_id: None,
            };
            assert!(validate_pq_auth_seam_preflight(&bad_seam, true, true, false).is_err());

            for invalid_seam in [
                RoomPqAuthSeamRequest {
                    client_id: String::from("org.example.room"),
                    issuer: Some(String::from("https://auth.example.org/#frag")),
                    authorize_url: None,
                    token_url: None,
                    audience: None,
                    allowed_origins: Vec::new(),
                    mobile_callback: None,
                    prefers_ephemeral_session: false,
                    passkey_rp_id: None,
                },
                RoomPqAuthSeamRequest {
                    client_id: String::from("org.example.room"),
                    issuer: Some(String::from("https://auth.example.org")),
                    authorize_url: Some(String::from("https://auth.example.org/auth#x")),
                    token_url: None,
                    audience: None,
                    allowed_origins: Vec::new(),
                    mobile_callback: None,
                    prefers_ephemeral_session: false,
                    passkey_rp_id: None,
                },
                RoomPqAuthSeamRequest {
                    client_id: String::from("org example room"),
                    issuer: Some(String::from("https://auth.example.org")),
                    authorize_url: None,
                    token_url: None,
                    audience: None,
                    allowed_origins: Vec::new(),
                    mobile_callback: None,
                    prefers_ephemeral_session: false,
                    passkey_rp_id: None,
                },
                RoomPqAuthSeamRequest {
                    client_id: String::from("org.example.room"),
                    issuer: Some(String::from("https://auth.example.org")),
                    authorize_url: None,
                    token_url: None,
                    audience: Some(String::from("bad\naudience")),
                    allowed_origins: Vec::new(),
                    mobile_callback: None,
                    prefers_ephemeral_session: false,
                    passkey_rp_id: None,
                },
            ] {
                assert!(
                    validate_pq_auth_seam_preflight(&invalid_seam, true, true, false).is_err(),
                    "expected seam to fail validation: {invalid_seam:?}"
                );
            }

            let minted = cloudflare::RoomSecretBundle::generate(None, None).unwrap();
            let outcome = cloudflare::RoomDeployOutcome {
                account_id: String::from("0123456789abcdef0123456789abcdef"),
                d1_id: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: cloudflare::RoomWorkerOutcome {
                    role: cloudflare::RoomWorkerRole::Web,
                    script_name: String::from("room-web"),
                    worker_url: Some(String::from("https://room.example.org")),
                    workers_dev_url: None,
                    attachment: None,
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    kv_bindings: Vec::new(),
                    applied_secrets: vec![String::from("PQ_SIGNING_SEED_V2")],
                },
                mcp: cloudflare::RoomWorkerOutcome {
                    role: cloudflare::RoomWorkerRole::Mcp,
                    script_name: String::from("room-mcp"),
                    worker_url: Some(String::from("https://mcp.example.org")),
                    workers_dev_url: None,
                    attachment: None,
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    kv_bindings: Vec::new(),
                    applied_secrets: vec![String::from("PQ_VERIFY_KEYS_V2")],
                },
                backup: None,
                pq_secrets: Some(minted.metadata()),
            };
            let pq_cfg = build_pq_auth_config_from_room(seam, &minted, &outcome).unwrap();
            assert_eq!(pq_cfg.session.issuer, "https://room.example.org");
            assert_eq!(pq_cfg.session.audience, "https://mcp.example.org");
            assert_eq!(
                pq_cfg.allowed_origins,
                vec!["https://room.example.org", "https://mcp.example.org"]
            );

            let mut no_web_url = outcome.clone();
            no_web_url.web.worker_url = None;
            let explicit_cfg =
                build_pq_auth_config_from_room(&explicit_issuer_seam, &minted, &no_web_url)
                    .unwrap();
            assert_eq!(explicit_cfg.session.issuer, "https://auth.example.org");
            assert_eq!(
                explicit_cfg.allowed_origins,
                vec!["https://auth.example.org", "https://mcp.example.org"]
            );

            let res = CfRoomDeployResult { outcome, pq_auth_configured: true };
            let json_str = serde_json::to_string(&res).unwrap();
            assert!(json_str.contains("\"pqAuthConfigured\":true"));
            for (_name, secret) in minted
                .secrets_for_kinds(&cloudflare::RoomWorkerRole::Web.default_generated_secrets())
            {
                assert!(!json_str.contains(secret));
            }
        }
        #[cfg(not(feature = "pq-auth"))]
        {
            assert!(
                validate_pq_auth_seam_preflight(seam, true, true, false)
                    .unwrap_err()
                    .contains("pq-auth")
            );
        }
    }
}
