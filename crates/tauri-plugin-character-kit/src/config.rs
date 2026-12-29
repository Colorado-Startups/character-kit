//! Per-app configuration passed into [`crate::init`] without hardcoding app values in the kit.

use std::{collections::HashMap, fmt};

use character_kit_core::{
    bundle::Bundle,
    entitlements::{self, EntitlementsMode, SkuEntry},
    files, oauth, pq_auth,
};

/// Key prefix reserved for internal native provider session persistence in OS keychain storage.
pub const RESERVED_SECRET_PREFIX: &str = "__character_kit_";

/// App-supplied runtime configuration for `tauri-plugin-character-kit`.
#[derive(Clone)]
pub struct PluginConfig {
    pub app_name: String,
    pub service_id: String,
    pub writable_secrets: Vec<String>,
    pub readable_secrets: Vec<String>,
    pub cf_provider: Option<oauth::Provider>,
    pub hf_provider: Option<oauth::Provider>,
    pub requires_github: bool,
    pub gh_client_id: Option<String>,
    pub oauth_providers: HashMap<String, oauth::Provider>,
    pub pq_auth: Option<pq_auth::PqAuthConfig>,
    pub allowed_http_hosts: Vec<String>,
    pub allowed_save_extensions: Vec<String>,
    pub bundle_json: Option<String>,
    pub bundles: HashMap<String, String>,
    pub entitlements_mode: EntitlementsMode,
    pub iap_catalog: Vec<SkuEntry>,
    pub approval_path: String,
    pub state_filename: String,
    pub user_agent: String,
}

impl fmt::Debug for PluginConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PluginConfig")
            .field("app_name", &self.app_name)
            .field("service_id", &self.service_id)
            .field("writable_secrets", &self.writable_secrets)
            .field("readable_secrets", &self.readable_secrets)
            .field("has_cf_provider", &self.cf_provider.is_some())
            .field("has_hf_provider", &self.hf_provider.is_some())
            .field("requires_github", &self.requires_github)
            .field("has_gh_client_id", &self.gh_client_id.is_some())
            .field("oauth_provider_count", &self.oauth_providers.len())
            .field("has_pq_auth", &self.pq_auth.is_some())
            .field("allowed_http_hosts", &self.allowed_http_hosts)
            .field("allowed_save_extensions", &self.allowed_save_extensions)
            .field("bundle_bytes", &self.bundle_json.as_ref().map(String::len))
            .field("bundle_count", &self.bundles.len())
            .field("entitlements_mode", &self.entitlements_mode)
            .field("iap_catalog_count", &self.iap_catalog.len())
            .field("approval_path", &self.approval_path)
            .field("state_filename", &self.state_filename)
            .field("user_agent", &self.user_agent)
            .finish()
    }
}

impl PluginConfig {
    /// Creates a minimal [`PluginConfig`] with safe defaults and zero pre-registered credentials.
    pub fn new(app_name: impl Into<String>, service_id: impl Into<String>) -> Self {
        Self {
            app_name: app_name.into(),
            service_id: service_id.into(),
            writable_secrets: Vec::new(),
            readable_secrets: Vec::new(),
            cf_provider: None,
            hf_provider: None,
            requires_github: false,
            gh_client_id: None,
            oauth_providers: HashMap::new(),
            pq_auth: None,
            allowed_http_hosts: Vec::new(),
            allowed_save_extensions: vec![String::from("zip"), String::from("json")],
            bundle_json: None,
            bundles: HashMap::new(),
            entitlements_mode: EntitlementsMode::AlwaysUnlocked,
            iap_catalog: Vec::new(),
            approval_path: String::from("approve.html"),
            state_filename: String::from("state.json"),
            user_agent: String::from("tauri-plugin-character-kit/0.1"),
        }
    }

    /// Validates identifiers, readable/writable secret subset invariant, paths, and optional bundle.
    pub fn validate(&self) -> Result<(), String> {
        if self.app_name.trim().is_empty() {
            return Err(String::from("PluginConfig.app_name cannot be empty"));
        }
        if self.service_id.trim().is_empty() {
            return Err(String::from("PluginConfig.service_id cannot be empty"));
        }
        if self.user_agent.trim().is_empty() {
            return Err(String::from("PluginConfig.user_agent cannot be empty"));
        }
        if self.requires_github
            && self.gh_client_id.as_deref().map(str::trim).unwrap_or("").is_empty()
        {
            return Err(String::from(
                "PluginConfig.gh_client_id is required when requires_github is true",
            ));
        }
        for key in self.writable_secrets.iter().chain(self.readable_secrets.iter()) {
            if key.trim().starts_with(RESERVED_SECRET_PREFIX) {
                return Err(format!(
                    "Secret key prefix {RESERVED_SECRET_PREFIX} is reserved for native sessions"
                ));
            }
        }
        for key in &self.readable_secrets {
            if !self.writable_secrets.iter().any(|w| w == key) {
                return Err(format!(
                    "readable_secrets key {key} must also be listed in writable_secrets"
                ));
            }
        }
        let clean_approval = self.approval_path.trim();
        let rel = files::validate_relative_path(clean_approval).map_err(|e| e.to_string())?;
        if rel.extension().and_then(|e| e.to_str()) != Some("html") {
            return Err(String::from("PluginConfig.approval_path must end with .html"));
        }
        files::validate_save_name(&self.state_filename, &["json"]).map_err(|e| e.to_string())?;
        if let Some(raw) = self.bundle_json.as_deref() {
            Bundle::from_json(raw).map_err(|e| format!("Invalid bundled Worker artifact: {e}"))?;
        }
        for (key, raw) in &self.bundles {
            if key.trim().is_empty() {
                return Err(String::from("PluginConfig.bundles keys cannot be empty"));
            }
            Bundle::from_json(raw)
                .map_err(|e| format!("Invalid bundled Worker artifact for {key}: {e}"))?;
        }
        entitlements::validate_catalog(&self.iap_catalog).map_err(|e| e.to_string())?;
        if let Some(ref pq_cfg) = self.pq_auth {
            #[cfg(not(feature = "pq-auth"))]
            {
                let _ = pq_cfg;
                return Err(String::from(
                    "PluginConfig.pq_auth requires the pq-auth feature on tauri-plugin-character-kit",
                ));
            }
            #[cfg(feature = "pq-auth")]
            pq_cfg.validate()?;
        }
        Ok(())
    }
}
