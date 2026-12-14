//! Managed Tauri plugin state holding native tokens, allowlisted secrets, and approval dialogs.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::Duration,
};

use character_kit_core::{
    approval::ApprovalGate,
    github::GitHubAuth,
    net::HostAllowlist,
    oauth::{Flow, SignInSlot, Token},
    secrets::{AllowlistStore, SecretError, SecretStore},
};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

use crate::{config::PluginConfig, keyring_store::KeyringStore};

const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);

/// Wrapper allowing trait-object backends inside [`AllowlistStore`].
pub struct BoxedStore(pub Box<dyn SecretStore>);

impl SecretStore for BoxedStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        self.0.get(service, key)
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.0.has(service, key)
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        self.0.set(service, key, value)
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        self.0.delete(service, key)
    }
}

/// Pending loopback OAuth flow stored natively per external provider ID.
#[derive(Default)]
pub struct PendingOAuth {
    pub slot: SignInSlot,
    pub generation: u64,
    pub flow: Option<Flow>,
    pub cancel_rx: Option<tokio::sync::oneshot::Receiver<()>>,
}

/// Shared Tauri-managed plugin state. Tokens stay strictly inside Rust memory.
pub struct PluginState {
    pub config: PluginConfig,
    pub secrets: AllowlistStore<BoxedStore>,
    pub readable_secrets: HashSet<String>,
    pub cf_slot: SignInSlot,
    pub cf_token: Mutex<Option<Token>>,
    pub gh_auth: GitHubAuth,
    pub oauth_pending: Mutex<HashMap<String, PendingOAuth>>,
    pub oauth_tokens: Mutex<HashMap<String, Token>>,
    pub approval: ApprovalGate,
    pub http_allowlist: HostAllowlist,
    pub http: reqwest::Client,
}

impl PluginState {
    /// Initializes managed plugin state backed by the OS keychain ([`KeyringStore`]).
    pub fn new(config: PluginConfig) -> Result<Self, String> {
        Self::with_store(config, Box::new(KeyringStore))
    }

    /// Initializes managed plugin state using an injected [`SecretStore`] backend.
    pub fn with_store(config: PluginConfig, store: Box<dyn SecretStore>) -> Result<Self, String> {
        config.validate()?;
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;
        let secrets = AllowlistStore::new(BoxedStore(store), &config.writable_secrets);
        let readable_secrets = config.readable_secrets.iter().cloned().collect();
        let http_allowlist = HostAllowlist::new(&config.allowed_http_hosts);
        Ok(Self {
            config,
            secrets,
            readable_secrets,
            cf_slot: SignInSlot::new(),
            cf_token: Mutex::new(None),
            gh_auth: GitHubAuth::new(),
            oauth_pending: Mutex::new(HashMap::new()),
            oauth_tokens: Mutex::new(HashMap::new()),
            approval: ApprovalGate::new(),
            http_allowlist,
            http,
        })
    }

    /// Returns a current Cloudflare bearer token from memory.
    pub fn cf_bearer(&self) -> Result<String, String> {
        let guard = self.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        let Some(token) = guard.as_ref() else {
            return Err(String::from("Connect Cloudflare first"));
        };
        token
            .bearer()
            .map(ToOwned::to_owned)
            .ok_or_else(|| String::from("Cloudflare session expired; reconnect Cloudflare first"))
    }

    /// Returns a current GitHub App bearer token from memory.
    pub fn gh_bearer(&self) -> Result<String, String> {
        self.gh_auth.bearer().map_err(|e| e.to_string())
    }

    /// Opens an isolated `approve-*` window showing `payload` and waits for explicit approval.
    pub async fn request_approval<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        title: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let pretty = serde_json::to_string_pretty(payload).map_err(|e| e.to_string())?;
        let ticket = self.approval.open(pretty);
        let label = ticket.label.clone();

        let win = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::App(self.config.approval_path.clone().into()),
        )
        .title(title)
        .inner_size(520.0, 440.0)
        .resizable(false)
        .build()
        .map_err(|e| {
            self.approval.cancel(&label);
            e.to_string()
        })?;
        let _ = win.set_focus();

        let wait_res = tokio::time::timeout(APPROVAL_TIMEOUT, ticket.receiver).await;
        let approved = matches!(wait_res, Ok(Ok(true)));
        if !approved {
            self.approval.cancel(&label);
            if let Some(open_win) = app.get_webview_window(&label) {
                let _ = open_win.close();
            }
            return Err(String::from("Operation approval cancelled or timed out"));
        }
        Ok(())
    }
}
