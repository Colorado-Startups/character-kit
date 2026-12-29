//! Managed Tauri plugin state holding native tokens, allowlisted secrets, and approval dialogs.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use character_kit_core::{
    approval::ApprovalGate,
    entitlements::{EntitlementBackend, EntitlementSnapshot},
    github::{GitHubAuth, PendingAuthorization},
    net::HostAllowlist,
    oauth::{Flow, SignInSlot, Token},
    secrets::{AllowlistStore, SecretError, SecretStore},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

use crate::{config::PluginConfig, keyring_store::KeyringStore};

const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);
const CF_TOKEN_KEY: &str = "__character_kit_cf_token";
const GH_TOKEN_KEY: &str = "__character_kit_gh_token";
const HF_TOKEN_KEY: &str = "__character_kit_hf_token";

/// Wrapper allowing shared trait-object backends inside [`AllowlistStore`] and native session storage.
#[derive(Clone)]
pub struct SharedStore(pub Arc<dyn SecretStore>);

impl SecretStore for SharedStore {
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

#[derive(Serialize, Deserialize)]
struct StoredToken {
    secret: String,
    refresh_secret: Option<String>,
    expires_at_unix: u64,
}

fn now_unix_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_secs()
}

/// Pending loopback OAuth flow stored natively per external provider ID.
#[derive(Default)]
pub struct PendingOAuth {
    pub slot: SignInSlot,
    pub generation: u64,
    pub flow: Option<Flow>,
    pub cancel_rx: Option<tokio::sync::oneshot::Receiver<()>>,
}

/// Shared Tauri-managed plugin state. Tokens stay strictly inside Rust memory and native keychain entries.
pub struct PluginState {
    pub config: PluginConfig,
    pub secrets: AllowlistStore<SharedStore>,
    provider_store: SharedStore,
    pub readable_secrets: HashSet<String>,
    pub cf_slot: SignInSlot,
    pub cf_token: Mutex<Option<Token>>,
    pub hf_slot: SignInSlot,
    pub hf_token: Mutex<Option<Token>>,
    pub gh_auth: GitHubAuth,
    gh_store_lock: Mutex<()>,
    pub room_deploy_lock: tokio::sync::Mutex<()>,
    pub oauth_pending: Mutex<HashMap<String, PendingOAuth>>,
    pub oauth_tokens: Mutex<HashMap<String, Token>>,
    pub approval: ApprovalGate,
    pub entitlement_backend: Arc<dyn EntitlementBackend>,
    #[cfg(feature = "pq-auth")]
    pq_auth_runtime: std::sync::RwLock<Option<Arc<dyn crate::pq_auth::CharacterKitPqAuthApi>>>,
    #[cfg(all(target_os = "ios", feature = "pq-auth"))]
    ios_channel: std::sync::RwLock<Option<crate::pq_auth::SharedIosChannel>>,
    #[cfg(all(target_os = "ios", feature = "pq-auth"))]
    ios_passkey_provider: std::sync::RwLock<Option<Arc<dyn pq_auth_native::NativePasskeyProvider>>>,
    #[cfg(all(target_os = "windows", feature = "winrt-store"))]
    pub winrt_backend: Option<Arc<crate::store_backend::WinRtStoreBackend>>,
    pub http_allowlist: HostAllowlist,
    pub http: reqwest::Client,
    pub hf_http: reqwest::Client,
    pub desk_http: reqwest::Client,
}

impl PluginState {
    /// Initializes managed plugin state backed by the OS keychain ([`KeyringStore`]).
    pub fn new(config: PluginConfig) -> Result<Self, String> {
        Self::with_shared_store(config, Arc::new(KeyringStore))
    }

    /// Initializes managed plugin state using an injected boxed [`SecretStore`] backend.
    pub fn with_store(config: PluginConfig, store: Box<dyn SecretStore>) -> Result<Self, String> {
        Self::with_shared_store(config, Arc::from(store))
    }

    /// Initializes managed plugin state using a shared [`SecretStore`] backend and restores valid sessions.
    pub fn with_shared_store(
        config: PluginConfig,
        store: Arc<dyn SecretStore>,
    ) -> Result<Self, String> {
        #[cfg(all(target_os = "windows", feature = "winrt-store"))]
        {
            let winrt = Arc::new(crate::store_backend::WinRtStoreBackend::default());
            let mut state = Self::with_backends(config, store, winrt.clone())?;
            state.winrt_backend = Some(winrt);
            Ok(state)
        }
        #[cfg(not(all(target_os = "windows", feature = "winrt-store")))]
        {
            Self::with_backends(
                config,
                store,
                crate::store_backend::default_platform_entitlement_backend(),
            )
        }
    }

    /// Initializes managed plugin state using injected secret and Store entitlement backends.
    pub fn with_backends(
        config: PluginConfig,
        store: Arc<dyn SecretStore>,
        entitlement_backend: Arc<dyn EntitlementBackend>,
    ) -> Result<Self, String> {
        config.validate()?;
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;
        let hf_http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("Failed to initialize Hugging Face HTTP client: {e}"))?;
        let desk_http = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("Failed to initialize desk HTTP client: {e}"))?;
        let shared = SharedStore(store);
        let secrets = AllowlistStore::new(shared.clone(), &config.writable_secrets);
        let readable_secrets = config.readable_secrets.iter().cloned().collect();
        let http_allowlist = HostAllowlist::new(&config.allowed_http_hosts);
        let state = Self {
            config,
            secrets,
            provider_store: shared,
            readable_secrets,
            cf_slot: SignInSlot::new(),
            cf_token: Mutex::new(None),
            hf_slot: SignInSlot::new(),
            hf_token: Mutex::new(None),
            gh_auth: GitHubAuth::new(),
            gh_store_lock: Mutex::new(()),
            room_deploy_lock: tokio::sync::Mutex::new(()),
            oauth_pending: Mutex::new(HashMap::new()),
            oauth_tokens: Mutex::new(HashMap::new()),
            approval: ApprovalGate::new(),
            entitlement_backend,
            #[cfg(feature = "pq-auth")]
            pq_auth_runtime: std::sync::RwLock::new(None),
            #[cfg(all(target_os = "ios", feature = "pq-auth"))]
            ios_channel: std::sync::RwLock::new(None),
            #[cfg(all(target_os = "ios", feature = "pq-auth"))]
            ios_passkey_provider: std::sync::RwLock::new(None),
            #[cfg(all(target_os = "windows", feature = "winrt-store"))]
            winrt_backend: None,
            http_allowlist,
            http,
            hf_http,
            desk_http,
        };
        if let Some(cf) = state.load_persisted_token(CF_TOKEN_KEY) {
            *state.cf_token.lock().unwrap_or_else(|e| e.into_inner()) = Some(cf);
        }
        if let Some(hf) = state.load_persisted_token(HF_TOKEN_KEY) {
            *state.hf_token.lock().unwrap_or_else(|e| e.into_inner()) = Some(hf);
        }
        if let Some(gh) = state.load_persisted_token(GH_TOKEN_KEY) {
            state.gh_auth.restore_token(gh);
        }
        Ok(state)
    }

    fn load_persisted_token(&self, key: &str) -> Option<Token> {
        let raw = self.provider_store.get(&self.config.service_id, key).ok().flatten()?;
        let Ok(stored) = serde_json::from_str::<StoredToken>(&raw) else {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return None;
        };
        let remaining = stored.expires_at_unix.saturating_sub(now_unix_secs());
        if remaining == 0 {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return None;
        }
        Some(Token::from_remaining(stored.secret, stored.refresh_secret, remaining))
    }

    fn persist_token_fields(
        &self,
        key: &str,
        secret: &str,
        refresh: Option<&str>,
        remaining_secs: u64,
    ) -> Result<(), String> {
        if remaining_secs == 0 {
            return self
                .provider_store
                .delete(&self.config.service_id, key)
                .map_err(|e| e.to_string());
        }
        let entry = StoredToken {
            secret: secret.to_owned(),
            refresh_secret: refresh.map(ToOwned::to_owned),
            expires_at_unix: now_unix_secs().saturating_add(remaining_secs),
        };
        let json = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
        self.provider_store.set(&self.config.service_id, key, &json).map_err(|e| e.to_string())
    }

    /// Persists the active Cloudflare OAuth token under a native-only keychain slot.
    pub fn persist_cf_token(&self, token: &Token) -> Result<(), String> {
        let Some(bearer) = token.bearer() else {
            return self.clear_cf_token();
        };
        self.persist_token_fields(
            CF_TOKEN_KEY,
            bearer,
            token.refresh_token(),
            token.remaining_secs(),
        )
    }

    /// Clears any persisted Cloudflare OAuth token from native keychain storage.
    pub fn clear_cf_token(&self) -> Result<(), String> {
        self.provider_store.delete(&self.config.service_id, CF_TOKEN_KEY).map_err(|e| e.to_string())
    }

    /// Persists the active Hugging Face OAuth token under a native-only keychain slot.
    pub fn persist_hf_token(&self, token: &Token) -> Result<(), String> {
        let Some(bearer) = token.bearer() else {
            return self.clear_hf_token();
        };
        self.persist_token_fields(
            HF_TOKEN_KEY,
            bearer,
            token.refresh_token(),
            token.remaining_secs(),
        )
    }

    /// Clears any persisted Hugging Face OAuth token from native keychain storage.
    pub fn clear_hf_token(&self) -> Result<(), String> {
        self.provider_store.delete(&self.config.service_id, HF_TOKEN_KEY).map_err(|e| e.to_string())
    }

    /// Returns a current Hugging Face bearer token from memory.
    pub fn hf_bearer(&self) -> Result<String, String> {
        let guard = self.hf_token.lock().unwrap_or_else(|e| e.into_inner());
        let Some(token) = guard.as_ref() else {
            return Err(String::from("Connect Hugging Face first"));
        };
        token.bearer().map(ToOwned::to_owned).ok_or_else(|| {
            String::from("Hugging Face session expired; reconnect Hugging Face first")
        })
    }

    /// Persists the active GitHub App token under a native-only keychain slot, serialized with disconnect.
    pub fn persist_gh_token(&self) -> Result<(), String> {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((secret, refresh, remaining)) = self.gh_auth.export_token_snapshot() {
            self.persist_token_fields(GH_TOKEN_KEY, &secret, refresh.as_deref(), remaining)?;
        }
        Ok(())
    }

    /// Reserves the next GitHub device-flow generation under `gh_store_lock`, serializing with keychain commits.
    pub fn begin_gh_device_start(&self) -> u64 {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.gh_auth.begin_start()
    }

    /// Starts a GitHub App device login whose initial generation increment is serialized with commits.
    pub async fn start_gh_device(
        &self,
        client_id: &str,
    ) -> Result<character_kit_core::github::PublicDevicePrompt, String> {
        let generation = self.begin_gh_device_start();
        self.gh_auth
            .start_from_generation(
                &self.http,
                character_kit_core::github::DEVICE_CODE_URL,
                client_id,
                generation,
            )
            .await
            .map_err(|e| e.to_string())
    }

    /// Persists a staged GitHub authorization before replacing memory, keeping prior logins on error.
    pub fn commit_gh_authorized(&self, staged: PendingAuthorization) -> Result<(), String> {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        if !self.gh_auth.is_generation_current(staged.generation()) {
            return Err(String::from("GitHub sign-in was cancelled"));
        }
        if let Some((secret, refresh, remaining)) = staged.export_token_snapshot() {
            self.persist_token_fields(GH_TOKEN_KEY, &secret, refresh.as_deref(), remaining)?;
        }
        self.gh_auth.commit_authorized(staged).map_err(|e| e.to_string())
    }

    /// Clears the in-memory and persisted GitHub App session atomically and propagates keychain errors.
    pub fn disconnect_gh(&self) -> Result<(), String> {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.gh_auth.disconnect();
        self.clear_gh_token()
    }

    /// Clears any persisted GitHub App token from native keychain storage.
    pub fn clear_gh_token(&self) -> Result<(), String> {
        self.provider_store.delete(&self.config.service_id, GH_TOKEN_KEY).map_err(|e| e.to_string())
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

    /// Returns current resolved character entitlements from the configured Store/OSS backend.
    pub fn current_entitlements(&self) -> Result<EntitlementSnapshot, String> {
        self.entitlement_backend
            .current_entitlements(self.config.entitlements_mode, &self.config.iap_catalog)
            .map_err(|e| e.to_string())
    }

    /// Installs the active post-quantum auth runtime used by `pq_auth_*` and `pq_passkey_*` commands.
    #[cfg(feature = "pq-auth")]
    pub fn set_pq_auth_runtime(&self, runtime: Arc<dyn crate::pq_auth::CharacterKitPqAuthApi>) {
        *self.pq_auth_runtime.write().unwrap_or_else(|e| e.into_inner()) = Some(runtime);
    }

    /// Returns the active post-quantum auth runtime if configured.
    #[cfg(feature = "pq-auth")]
    pub fn pq_auth_runtime(&self) -> Option<Arc<dyn crate::pq_auth::CharacterKitPqAuthApi>> {
        self.pq_auth_runtime.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Stores the shared iOS Swift plugin channel registered during setup.
    #[cfg(all(target_os = "ios", feature = "pq-auth"))]
    pub fn set_ios_channel(&self, channel: crate::pq_auth::SharedIosChannel) {
        *self.ios_channel.write().unwrap_or_else(|e| e.into_inner()) = Some(channel);
    }

    /// Returns the shared iOS Swift plugin channel if registered.
    #[cfg(all(target_os = "ios", feature = "pq-auth"))]
    pub fn ios_channel(&self) -> Option<crate::pq_auth::SharedIosChannel> {
        self.ios_channel.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Stores the standalone iOS `ASAuthorizationController` passkey provider registered during setup.
    #[cfg(all(target_os = "ios", feature = "pq-auth"))]
    pub fn set_ios_passkey_provider(
        &self,
        provider: Arc<dyn pq_auth_native::NativePasskeyProvider>,
    ) {
        *self.ios_passkey_provider.write().unwrap_or_else(|e| e.into_inner()) = Some(provider);
    }

    /// Returns the standalone iOS passkey provider if registered.
    #[cfg(all(target_os = "ios", feature = "pq-auth"))]
    pub fn ios_passkey_provider(&self) -> Option<Arc<dyn pq_auth_native::NativePasskeyProvider>> {
        self.ios_passkey_provider.read().unwrap_or_else(|e| e.into_inner()).clone()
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

        let approval_url = self.config.approval_path.trim().to_owned();
        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(approval_url.into()))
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
