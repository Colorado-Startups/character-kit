//! Shared Tauri 2 plugin providing the 44 standard native commands across all Hero Agent apps.
//!
//! Host apps must also register companion plugins `tauri_plugin_opener::init()` (used by
//! `cf_connect`, `hf_connect`, `oauth_loopback_start`, and desktop `pq_auth_start_login`) and
//! `tauri_plugin_dialog::init()` (used by desktop `save_download`) before or alongside [`init`].
//!
//! Native provider tokens remain isolated outside IPC and are persisted only in OS keychain
//! entries prefixed with `__character_kit_` (`cf_token` reaches `api.cloudflare.com`, `hf_token`
//! reaches only `huggingface.co/oauth/*`, `huggingface.co/api/*`, and
//! `huggingface.co/<owner>/<repo>/resolve/main/...` with HTTP redirects disabled, `gh_token`
//! reaches `api.github.com`, and `oauth_tokens` reach only their configured provider URL).
//! When the default `pq-auth` feature is enabled, post-quantum session tokens (`pq_auth_*`, backed
//! by `pq-auth-native` / `pq-auth-tauri` `v0.2.0`) stay strictly in OS keychain storage (`iOS`
//! Protected Data Store on iOS; Keychain / Credential Manager / Secret Service on desktop), are
//! verified with `ML-DSA-65`, and only reach HTTPS origins listed in `PluginConfig.pq_auth.allowed_origins`.

pub mod commands;
pub mod config;
pub mod keyring_store;
#[cfg(feature = "pq-auth")]
pub mod pq_auth;
pub mod state;
pub mod store_backend;

use std::sync::Arc;

use character_kit_core::entitlements::EntitlementBackend;
use tauri::{
    Manager, RunEvent, Runtime, WindowEvent,
    plugin::{Builder, TauriPlugin},
};

pub use config::PluginConfig;
pub use state::PluginState;

pub fn init_with_backend<R: Runtime>(
    config: PluginConfig,
    entitlement_backend: Arc<dyn EntitlementBackend>,
) -> Result<TauriPlugin<R>, String> {
    let plugin_state = PluginState::with_backends(
        config,
        Arc::new(keyring_store::KeyringStore),
        entitlement_backend,
    )?;
    build_plugin(plugin_state)
}

pub fn init<R: Runtime>(config: PluginConfig) -> Result<TauriPlugin<R>, String> {
    let plugin_state = PluginState::new(config)?;
    build_plugin(plugin_state)
}

#[cfg(feature = "pq-auth")]
pub fn init_with_pq_auth_runtime<R: Runtime>(
    config: PluginConfig,
    runtime: Arc<dyn pq_auth::CharacterKitPqAuthApi>,
) -> Result<TauriPlugin<R>, String> {
    let plugin_state = PluginState::new(config)?;
    plugin_state.set_pq_auth_runtime(runtime);
    build_plugin(plugin_state)
}

fn build_plugin<R: Runtime>(plugin_state: PluginState) -> Result<TauriPlugin<R>, String> {
    Ok(Builder::new("character-kit")
        .setup(move |app, api| {
            #[cfg(all(any(target_os = "macos", target_os = "ios"), feature = "storekit2"))]
            if plugin_state.config.entitlements_mode
                == character_kit_core::entitlements::EntitlementsMode::StoreKit2
            {
                crate::store_backend::start_storekit2_observer();
            }

            #[cfg(all(target_os = "ios", feature = "pq-auth"))]
            {
                let (ios_channel, ios_plugin_err) =
                    match api.register_ios_plugin(pq_auth_tauri::plugin::ios_plugin_init()) {
                        Ok(handle) => (
                            Some(crate::pq_auth::SharedIosChannel(Arc::new(
                                pq_auth_tauri::TauriIosMobileChannel::new(handle),
                            ))),
                            None,
                        ),
                        Err(err) => (None, Some(err.to_string())),
                    };
                if let Some(ref channel) = ios_channel {
                    plugin_state.set_ios_channel(channel.clone());
                    let passkey: Arc<dyn character_kit_core::pq_auth::NativePasskeyProvider> =
                        Arc::new(pq_auth_tauri::IosPasskeyProvider::new(channel.clone()));
                    plugin_state.set_ios_passkey_provider(passkey);
                }
                if plugin_state.pq_auth_runtime().is_none()
                    && let Some(ref pq_cfg) = plugin_state.config.pq_auth
                {
                    if let Some(err) = ios_plugin_err {
                        return Err(format!(
                            "Failed to register pq-auth-tauri iOS Swift plugin: {err}"
                        )
                        .into());
                    }
                    let runtime = crate::pq_auth::build_runtime_for_app(
                        app,
                        &plugin_state.config.service_id,
                        pq_cfg,
                        ios_channel,
                    )?;
                    plugin_state.set_pq_auth_runtime(runtime);
                } else if let Some(err) = ios_plugin_err {
                    eprintln!("character-kit: pq-auth-tauri iOS plugin unavailable: {err}");
                }
            }

            #[cfg(all(not(target_os = "ios"), feature = "pq-auth"))]
            {
                let _ = api;
                if plugin_state.pq_auth_runtime().is_none()
                    && let Some(ref pq_cfg) = plugin_state.config.pq_auth
                {
                    let runtime = crate::pq_auth::build_runtime_for_app(
                        app,
                        &plugin_state.config.service_id,
                        pq_cfg,
                    )?;
                    plugin_state.set_pq_auth_runtime(runtime);
                }
            }

            #[cfg(not(feature = "pq-auth"))]
            let _ = api;

            app.manage(plugin_state);
            Ok(())
        })
        .on_event(|app, event| {
            if let RunEvent::WindowEvent { label, event, .. } = event
                && commands::is_approval_window_label(label)
                && matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed)
            {
                app.state::<PluginState>().approval.cancel(label);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::secret_has,
            commands::secret_set,
            commands::secret_delete,
            commands::secret_clear_all,
            commands::secret_get,
            commands::approve_ready,
            commands::approve_answer,
            commands::cf_connect,
            commands::cf_disconnect,
            commands::cf_accounts,
            commands::cf_deploy,
            commands::cf_deploy_room,
            commands::cf_set_secrets,
            commands::cf_remove,
            commands::gh_device_start,
            commands::gh_device_poll,
            commands::gh_disconnect,
            commands::gh_orgs,
            commands::gh_create_repo,
            commands::hf_connect,
            commands::hf_disconnect,
            commands::hf_whoami,
            commands::hf_check_gated_models,
            commands::hf_create_space,
            commands::hf_upload_space,
            commands::oauth_loopback_start,
            commands::oauth_loopback_wait,
            commands::http_request,
            commands::fetch_public_https,
            commands::save_download,
            commands::state_load,
            commands::state_save,
            commands::iap_catalog,
            commands::iap_entitlements,
            commands::iap_purchase,
            commands::iap_restore,
            commands::character_desk_chat,
            commands::pq_auth_start_login,
            commands::pq_auth_session_status,
            commands::pq_auth_logout,
            commands::pq_auth_fetch_authenticated,
            commands::pq_passkey_available,
            commands::pq_passkey_register,
            commands::pq_passkey_authenticate,
        ])
        .build())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use character_kit_core::oauth::Token;
    use character_kit_core::secrets::{MemoryStore, SecretError, SecretStore};

    use super::*;

    #[test]
    fn config_validation_enforces_readable_subset_paths_and_approval_label_guard() {
        let mut cfg = PluginConfig::new("Sample Character", "org.example.sample");
        cfg.writable_secrets = vec![String::from("app-secret"), String::from("webhook-secret")];
        cfg.readable_secrets = vec![String::from("app-secret")];
        cfg.validate().unwrap();

        let state = PluginState::with_store(cfg.clone(), Box::new(MemoryStore::new())).unwrap();
        state.secrets.set(&state.config.service_id, "app-secret", "val-1").unwrap();
        assert_eq!(
            state.secrets.get(&state.config.service_id, "app-secret").unwrap().as_deref(),
            Some("val-1")
        );

        let mut bad_subset = cfg.clone();
        bad_subset.readable_secrets = vec![String::from("not-writable")];
        assert!(bad_subset.validate().is_err());

        let mut reserved = cfg.clone();
        reserved.writable_secrets.push(String::from("__character_kit_cf_token"));
        assert!(reserved.validate().is_err());

        let mut bad_approval_path = cfg.clone();
        bad_approval_path.approval_path = String::from("../approve.html");
        assert!(bad_approval_path.validate().is_err());

        assert!(!cfg.requires_github);
        let mut needs_gh_missing = cfg.clone();
        needs_gh_missing.requires_github = true;
        needs_gh_missing.gh_client_id = None;
        assert!(needs_gh_missing.validate().is_err());

        let mut needs_gh_blank = cfg.clone();
        needs_gh_blank.requires_github = true;
        needs_gh_blank.gh_client_id = Some(String::from("   "));
        assert!(needs_gh_blank.validate().is_err());

        let mut needs_gh_ok = cfg.clone();
        needs_gh_ok.requires_github = true;
        needs_gh_ok.gh_client_id = Some(String::from("Iv23liExampleClientId"));
        needs_gh_ok.validate().unwrap();

        assert!(commands::is_approval_window_label("approve-1"));
        assert!(!commands::is_approval_window_label("main"));
        assert!(!commands::is_approval_window_label("approve-"));
    }

    #[test]
    fn provider_tokens_persist_restore_expire_and_clear_without_ipc_exposure() {
        let store = Arc::new(MemoryStore::new());
        let mut cfg = PluginConfig::new("Sample Character", "org.example.sample");
        cfg.writable_secrets = vec![String::from("app-secret")];

        let state = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        let cf_tok =
            Token::with_refresh(String::from("cf-secret"), Some(String::from("cf-ref")), 900);
        state.persist_cf_token(&cf_tok).unwrap();
        let gh_tok = Token::with_refresh(String::from("gh-secret"), None, 900);
        state.gh_auth.restore_token(gh_tok);
        state.persist_gh_token().unwrap();

        // Allowlist blocks reading internal provider keys through web secret commands.
        assert!(matches!(
            state.secrets.get(&cfg.service_id, "__character_kit_cf_token"),
            Err(SecretError::UnknownKey(_))
        ));

        // Restart with a fresh PluginState backed by the same store restores valid sessions.
        let restarted = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert_eq!(restarted.cf_bearer().unwrap(), "cf-secret");
        assert_eq!(restarted.gh_bearer().unwrap(), "gh-secret");

        // Disconnect deletes persisted tokens so subsequent restarts start signed out.
        restarted.clear_cf_token().unwrap();
        restarted.disconnect_gh().unwrap();
        let after_disconnect = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert!(after_disconnect.cf_bearer().is_err());
        assert!(after_disconnect.gh_bearer().is_err());

        // Calling persist_gh_token after disconnect must not re-persist a cleared session.
        after_disconnect.gh_auth.restore_token(Token::with_refresh(
            String::from("gh-secret-2"),
            None,
            900,
        ));
        after_disconnect.disconnect_gh().unwrap();
        after_disconnect.persist_gh_token().unwrap();
        assert_eq!(store.get(&cfg.service_id, "__character_kit_gh_token").unwrap(), None);

        // Expired persisted entries are ignored and deleted from the store.
        store
            .set(
                &cfg.service_id,
                "__character_kit_cf_token",
                r#"{"secret":"stale","refresh_secret":null,"expires_at_unix":1}"#,
            )
            .unwrap();
        let after_expired = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert!(after_expired.cf_bearer().is_err());
        assert_eq!(store.get(&cfg.service_id, "__character_kit_cf_token").unwrap(), None);
    }

    struct FailingDeleteStore {
        inner: MemoryStore,
    }

    impl SecretStore for FailingDeleteStore {
        fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
            self.inner.get(service, key)
        }

        fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
            self.inner.has(service, key)
        }

        fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
            self.inner.set(service, key, value)
        }

        fn delete(&self, _service: &str, _key: &str) -> Result<(), SecretError> {
            Err(SecretError::Backend(String::from("keychain locked")))
        }
    }

    #[test]
    fn provider_disconnect_propagates_keychain_delete_failures() {
        let store = Arc::new(FailingDeleteStore { inner: MemoryStore::new() });
        let cfg = PluginConfig::new("Sample Character", "org.example.sample");
        let state = PluginState::with_shared_store(cfg, store).unwrap();
        state.gh_auth.restore_token(Token::with_refresh(String::from("gh-secret"), None, 900));
        state.persist_gh_token().unwrap();
        let err = state.disconnect_gh().unwrap_err();
        assert!(err.contains("keychain locked"));

        state.persist_cf_token(&Token::with_refresh(String::from("cf-secret"), None, 900)).unwrap();
        let cf_err = state.clear_cf_token().unwrap_err();
        assert!(cf_err.contains("keychain locked"));
    }

    struct FailingSetStore;

    impl SecretStore for FailingSetStore {
        fn get(&self, _service: &str, _key: &str) -> Result<Option<String>, SecretError> {
            Ok(None)
        }

        fn has(&self, _service: &str, _key: &str) -> Result<bool, SecretError> {
            Ok(false)
        }

        fn set(&self, _service: &str, _key: &str, _value: &str) -> Result<(), SecretError> {
            Err(SecretError::Backend(String::from("keychain write denied")))
        }

        fn delete(&self, _service: &str, _key: &str) -> Result<(), SecretError> {
            Ok(())
        }
    }

    #[test]
    fn provider_persist_propagates_keychain_write_failures() {
        let store = Arc::new(FailingSetStore);
        let cfg = PluginConfig::new("Sample Character", "org.example.sample");
        let state = PluginState::with_shared_store(cfg, store).unwrap();

        let cf_err = state
            .persist_cf_token(&Token::with_refresh(String::from("cf-secret"), None, 900))
            .unwrap_err();
        assert!(cf_err.contains("keychain write denied"));

        state.gh_auth.restore_token(Token::with_refresh(String::from("gh-secret"), None, 900));
        let gh_err = state.persist_gh_token().unwrap_err();
        assert!(gh_err.contains("keychain write denied"));
    }

    struct RejectReplaceStore {
        data: std::sync::Mutex<std::collections::HashMap<(String, String), String>>,
        reject_writes: std::sync::atomic::AtomicBool,
    }

    impl RejectReplaceStore {
        fn new() -> Self {
            Self {
                data: std::sync::Mutex::new(std::collections::HashMap::new()),
                reject_writes: std::sync::atomic::AtomicBool::new(false),
            }
        }
    }

    impl SecretStore for RejectReplaceStore {
        fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
            Ok(self.data.lock().unwrap().get(&(service.to_owned(), key.to_owned())).cloned())
        }

        fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
            Ok(self.data.lock().unwrap().contains_key(&(service.to_owned(), key.to_owned())))
        }

        fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
            if self.reject_writes.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(SecretError::Backend(String::from("keychain write denied")));
            }
            self.data
                .lock()
                .unwrap()
                .insert((service.to_owned(), key.to_owned()), value.to_owned());
            Ok(())
        }

        fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
            self.data.lock().unwrap().remove(&(service.to_owned(), key.to_owned()));
            Ok(())
        }
    }

    fn spawn_device_mock(replies: Vec<&'static str>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for body in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn failed_gh_reconnect_preserves_prior_login_in_memory_and_keychain() {
        let store = Arc::new(RejectReplaceStore::new());
        let cfg = PluginConfig::new("Sample Character", "org.example.sample");
        let state = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        state.gh_auth.restore_token(Token::with_refresh(String::from("old-gh-secret"), None, 900));
        state.persist_gh_token().unwrap();
        store.reject_writes.store(true, std::sync::atomic::Ordering::SeqCst);

        let base = spawn_device_mock(vec![
            r#"{"device_code":"dev-1","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
            r#"{"access_token":"new-gh-secret","token_type":"bearer","expires_in":3600}"#,
        ]);

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let staged = rt.block_on(async {
            state
                .gh_auth
                .start(&state.http, &format!("{base}/device"), "Iv1.testclient00")
                .await
                .unwrap();
            match state
                .gh_auth
                .poll_staged(&state.http, &format!("{base}/token"), "Iv1.testclient00")
                .await
                .unwrap()
            {
                character_kit_core::github::PollStage::Authorized(s) => s,
                other => panic!("expected Authorized, got {other:?}"),
            }
        });

        let err = state.commit_gh_authorized(staged).unwrap_err();
        assert!(err.contains("keychain write denied"));
        assert_eq!(state.gh_bearer().unwrap(), "old-gh-secret");

        let restored = PluginState::with_shared_store(cfg, store).unwrap();
        assert_eq!(restored.gh_bearer().unwrap(), "old-gh-secret");
    }

    #[test]
    fn cancelled_gh_commit_does_not_overwrite_keychain() {
        let store = Arc::new(RejectReplaceStore::new());
        let cfg = PluginConfig::new("Sample Character", "org.example.sample");
        let state = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        let base = spawn_device_mock(vec![
            r#"{"device_code":"dev-2","user_code":"EFGH-5678","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
            r#"{"access_token":"stale-gh-secret","token_type":"bearer","expires_in":3600}"#,
        ]);

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let staged = rt.block_on(async {
            state
                .gh_auth
                .start(&state.http, &format!("{base}/device"), "Iv1.testclient00")
                .await
                .unwrap();
            match state
                .gh_auth
                .poll_staged(&state.http, &format!("{base}/token"), "Iv1.testclient00")
                .await
                .unwrap()
            {
                character_kit_core::github::PollStage::Authorized(s) => s,
                other => panic!("expected Authorized, got {other:?}"),
            }
        });

        state.disconnect_gh().unwrap();
        let err = state.commit_gh_authorized(staged).unwrap_err();
        assert!(err.contains("cancelled"));
        assert!(state.gh_bearer().is_err());

        let restored = PluginState::with_shared_store(cfg, store).unwrap();
        assert!(restored.gh_bearer().is_err());
    }

    struct BlockingCommitStore {
        inner: RejectReplaceStore,
        enter_tx: std::sync::Mutex<Option<std::sync::mpsc::Sender<()>>>,
        release_rx: std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    }

    impl SecretStore for BlockingCommitStore {
        fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
            self.inner.get(service, key)
        }

        fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
            self.inner.has(service, key)
        }

        fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
            if let Some(tx) = self.enter_tx.lock().unwrap().take() {
                let _ = tx.send(());
            }
            if let Some(rx) = self.release_rx.lock().unwrap().take() {
                let _ = rx.recv_timeout(std::time::Duration::from_secs(2));
            }
            self.inner.set(service, key, value)
        }

        fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
            self.inner.delete(service, key)
        }
    }

    #[test]
    fn concurrent_gh_device_start_serializes_with_commit_gh_authorized() {
        let (enter_tx, enter_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let store = Arc::new(BlockingCommitStore {
            inner: RejectReplaceStore::new(),
            enter_tx: std::sync::Mutex::new(Some(enter_tx)),
            release_rx: std::sync::Mutex::new(Some(release_rx)),
        });
        let cfg = PluginConfig::new("Sample Character", "org.example.sample");
        let state = Arc::new(PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap());
        let base = spawn_device_mock(vec![
            r#"{"device_code":"dev-3","user_code":"IJKL-9012","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
            r#"{"access_token":"new-gh-secret","token_type":"bearer","expires_in":3600}"#,
        ]);

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let staged = rt.block_on(async {
            state
                .gh_auth
                .start(&state.http, &format!("{base}/device"), "Iv1.testclient00")
                .await
                .unwrap();
            match state
                .gh_auth
                .poll_staged(&state.http, &format!("{base}/token"), "Iv1.testclient00")
                .await
                .unwrap()
            {
                character_kit_core::github::PollStage::Authorized(s) => s,
                other => panic!("expected Authorized, got {other:?}"),
            }
        });

        let state_commit = Arc::clone(&state);
        let commit_handle = std::thread::spawn(move || state_commit.commit_gh_authorized(staged));

        enter_rx.recv().unwrap();
        let state_start = Arc::clone(&state);
        let start_handle = std::thread::spawn(move || state_start.begin_gh_device_start());
        std::thread::sleep(std::time::Duration::from_millis(50));
        let _ = release_tx.send(());

        commit_handle.join().unwrap().unwrap();
        let _new_gen = start_handle.join().unwrap();
        assert_eq!(state.gh_bearer().unwrap(), "new-gh-secret");

        let restored = PluginState::with_shared_store(cfg, store).unwrap();
        assert_eq!(restored.gh_bearer().unwrap(), "new-gh-secret");
    }

    #[test]
    fn begin_gh_device_start_before_commit_cancels_without_writing_keychain() {
        let store = Arc::new(RejectReplaceStore::new());
        let cfg = PluginConfig::new("Sample Character", "org.example.sample");
        let state = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        state.gh_auth.restore_token(Token::with_refresh(
            String::from("prior-gh-secret"),
            None,
            900,
        ));
        state.persist_gh_token().unwrap();

        let base = spawn_device_mock(vec![
            r#"{"device_code":"dev-4","user_code":"MNOP-3456","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
            r#"{"access_token":"superseded-gh-secret","token_type":"bearer","expires_in":3600}"#,
        ]);

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let staged = rt.block_on(async {
            state
                .gh_auth
                .start(&state.http, &format!("{base}/device"), "Iv1.testclient00")
                .await
                .unwrap();
            match state
                .gh_auth
                .poll_staged(&state.http, &format!("{base}/token"), "Iv1.testclient00")
                .await
                .unwrap()
            {
                character_kit_core::github::PollStage::Authorized(s) => s,
                other => panic!("expected Authorized, got {other:?}"),
            }
        });

        let _ = state.begin_gh_device_start();
        let err = state.commit_gh_authorized(staged).unwrap_err();
        assert!(err.contains("cancelled"));
        assert_eq!(state.gh_bearer().unwrap(), "prior-gh-secret");

        let restored = PluginState::with_shared_store(cfg, store).unwrap();
        assert_eq!(restored.gh_bearer().unwrap(), "prior-gh-secret");
    }

    #[test]
    fn multi_bundle_config_and_iap_backend_validate_and_resolve_cleanly() {
        use character_kit_core::bundle::{Bundle, Module, sha256_hex};
        use character_kit_core::entitlements::{
            EntitlementBackend, EntitlementsMode, MemoryEntitlementBackend, SkuEntry, SkuKind,
        };

        let mut cfg = PluginConfig::new("Sample Multi", "org.example.sample");
        cfg.entitlements_mode = EntitlementsMode::StoreKit2;
        cfg.iap_catalog = vec![
            SkuEntry {
                id: String::from("org.example.sample.legallas"),
                title: String::from("Legallas"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("legallas")],
                price_label: Some(String::from("$99.99")),
            },
            SkuEntry {
                id: String::from("org.example.sample.linken"),
                title: String::from("Linken"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("linken")],
                price_label: Some(String::from("$99.99")),
            },
        ];
        let mut bundle = Bundle {
            main_module: String::from("worker.mjs"),
            modules: vec![Module {
                name: String::from("worker.mjs"),
                content_type: String::from("application/javascript+module"),
                content_base64: String::from("ZXhwb3J0IGRlZmF1bHQge30="),
                sha256: sha256_hex(b"export default {}"),
            }],
            metadata: serde_json::json!({ "compatibility_date": "2026-12-01" }),
            migrations: Vec::new(),
            manifest_sha256: String::new(),
        };
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();
        cfg.bundles.insert(String::from("legallas"), serde_json::to_string(&bundle).unwrap());
        cfg.validate().unwrap();

        let secrets = Arc::new(MemoryStore::new());
        let entitlements = Arc::new(MemoryEntitlementBackend::default());
        let state = PluginState::with_backends(cfg.clone(), secrets, entitlements.clone()).unwrap();

        assert!(state.current_entitlements().unwrap().unlocked_slugs.is_empty());
        let snap = entitlements
            .purchase(cfg.entitlements_mode, &cfg.iap_catalog, "org.example.sample.legallas")
            .unwrap();
        assert!(snap.is_unlocked("legallas"));
        assert!(!snap.is_unlocked("linken"));
        assert!(state.current_entitlements().unwrap().is_unlocked("legallas"));
    }

    #[test]
    fn hf_token_persists_restores_expires_and_clears_without_ipc_exposure() {
        let store = Arc::new(MemoryStore::new());
        let mut cfg = PluginConfig::new("Sample Creative", "org.example.creative");
        cfg.writable_secrets = vec![String::from("app-secret")];

        let state = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        let hf_tok = Token::with_refresh(
            String::from("hf_secretValueForKeychain12345"),
            Some(String::from("hf_ref")),
            900,
        );
        state.persist_hf_token(&hf_tok).unwrap();

        // Allowlist blocks reading internal HF token key via web secret commands.
        assert!(matches!(
            state.secrets.get(&cfg.service_id, "__character_kit_hf_token"),
            Err(SecretError::UnknownKey(_))
        ));

        let restarted = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert_eq!(restarted.hf_bearer().unwrap(), "hf_secretValueForKeychain12345");

        restarted.clear_hf_token().unwrap();
        let after_clear = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert!(after_clear.hf_bearer().is_err());

        store
            .set(
                &cfg.service_id,
                "__character_kit_hf_token",
                r#"{"secret":"hf_stale","refresh_secret":null,"expires_at_unix":1}"#,
            )
            .unwrap();
        let after_expired = PluginState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert!(after_expired.hf_bearer().is_err());
        assert_eq!(store.get(&cfg.service_id, "__character_kit_hf_token").unwrap(), None);
    }
}
