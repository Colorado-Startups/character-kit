//! Platform bridge wiring `pq-auth-native` and `pq-auth-tauri` (`v0.2.0`) into Character Kit.
//!
//! - **Desktop (macOS / Windows / Linux):** RFC 8252 ephemeral `127.0.0.1:0` loopback PKCE via
//!   `PqAuthBridge::pq_auth_start_login` and `tauri-plugin-opener`.
//! - **iOS:** `ASWebAuthenticationSession` (Universal Links or RFC 8252 custom-scheme fallback) via
//!   `SessionManager::start_login_with_browser_auth` and `ASAuthorizationController` passkeys via
//!   `IosPasskeyProvider`.
//! - **Token custody:** tokens remain inside Rust memory and OS keychain storage (`Keychain`,
//!   iOS Protected Data Store, Credential Manager, Secret Service) and only cross outbound HTTPS
//!   to allowlisted origins via [`ReqwestProxyHttpClient`].

use std::{fmt, future::Future, sync::Arc, time::Duration};

use character_kit_core::pq_auth::{
    AuthHttpTransport, AuthenticationResponseJson, BrowserLauncher, Clock, MobileAuthCallback,
    NativePasskeyProvider, PqAuthConfig, PublicKeyCredentialCreationOptionsJson,
    PublicKeyCredentialRequestOptionsJson, RegistrationResponseJson, ReqwestAuthHttpTransport,
    SecretStore, SessionError, SessionManager, SessionSummary, SystemBrowserAuth,
    SystemBrowserAuthOptions, SystemClock,
};
use pq_auth_tauri::{
    AuthenticatedFetchRequest, AuthenticatedFetchResponse, AuthenticatedHttpClient, HttpMethod,
    IosChannelError, IosMobileChannel, IpcError, LogoutResponse, MAX_RESPONSE_BODY_BYTES,
    OriginAllowlist, PqAuthBridge, PqAuthBridgeApi, PqAuthBridgeConfig, ProxyWireRequest,
};
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

const PROXY_HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// Shares a single iOS Swift plugin channel across both `ASWebAuthenticationSession` and
/// `ASAuthorizationController` passkey providers.
#[derive(Clone)]
pub struct SharedIosChannel(pub Arc<dyn IosMobileChannel>);

impl fmt::Debug for SharedIosChannel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SharedIosChannel").finish_non_exhaustive()
    }
}

impl IosMobileChannel for SharedIosChannel {
    fn invoke_json(
        &self,
        command: &str,
        payload: &serde_json::Value,
    ) -> Result<serde_json::Value, IosChannelError> {
        self.0.invoke_json(command, payload)
    }
}

fn run_blocking_future<F: Future>(fut: F) -> Result<F::Output, IpcError> {
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        Ok(handle.block_on(fut))
    } else {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| IpcError::new("runtime_error", "HTTP runtime initialization failed"))?;
        Ok(rt.block_on(fut))
    }
}

fn scrub_auth_value(raw: &str, auth_value: &str) -> String {
    let mut out = raw.to_owned();
    if !auth_value.is_empty() {
        out = out.replace(auth_value, "[REDACTED]");
        if let Some(bearer) = auth_value.strip_prefix("Bearer ")
            && !bearer.is_empty()
        {
            out = out.replace(bearer, "[REDACTED]");
        }
    }
    out
}

/// Native no-redirect `reqwest` client implementing `pq_auth_tauri::AuthenticatedHttpClient`.
#[derive(Clone)]
pub struct ReqwestProxyHttpClient {
    client: reqwest::Client,
}

impl fmt::Debug for ReqwestProxyHttpClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReqwestProxyHttpClient").finish_non_exhaustive()
    }
}

impl ReqwestProxyHttpClient {
    /// Creates a no-redirect proxy client backed by OS native TLS.
    pub fn new() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .timeout(PROXY_HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("Failed to initialize PQ proxy HTTP client: {e}"))?;
        Ok(Self { client })
    }
}

impl AuthenticatedHttpClient for ReqwestProxyHttpClient {
    fn send(&self, request: ProxyWireRequest) -> Result<AuthenticatedFetchResponse, IpcError> {
        let method = match request.method {
            HttpMethod::Get => reqwest::Method::GET,
            HttpMethod::Post => reqwest::Method::POST,
            HttpMethod::Put => reqwest::Method::PUT,
            HttpMethod::Patch => reqwest::Method::PATCH,
            HttpMethod::Delete => reqwest::Method::DELETE,
            HttpMethod::Head => reqwest::Method::HEAD,
        };
        let auth_name = request.auth_header_name;
        let auth_val = request.auth_header_value;
        let client = self.client.clone();
        let url = request.url;
        let headers = request.headers;
        let body = request.body;
        let auth_scrub = auth_val.as_str().to_owned();

        run_blocking_future(async move {
            let mut builder = client.request(method, url);
            for (name, value) in headers {
                let hdr_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
                    .map_err(|_| IpcError::new("invalid_header", "invalid request header name"))?;
                let hdr_val = reqwest::header::HeaderValue::from_str(&value)
                    .map_err(|_| IpcError::new("invalid_header", "invalid request header value"))?;
                builder = builder.header(hdr_name, hdr_val);
            }
            let auth_hdr_name = reqwest::header::HeaderName::from_bytes(auth_name.as_bytes())
                .map_err(|_| IpcError::new("invalid_header", "invalid auth header name"))?;
            let auth_hdr_val = reqwest::header::HeaderValue::from_str(auth_val.as_str())
                .map_err(|_| IpcError::new("invalid_header", "invalid auth header value"))?;
            builder = builder.header(auth_hdr_name, auth_hdr_val);
            if let Some(payload) = body {
                builder = builder.body(payload);
            }

            let mut resp = builder.send().await.map_err(|e| {
                IpcError::new(
                    "network_error",
                    scrub_auth_value(&e.without_url().to_string(), &auth_scrub),
                )
            })?;
            let status = resp.status().as_u16();
            let mut resp_headers = std::collections::BTreeMap::new();
            for (name, value) in resp.headers() {
                if let Ok(val_str) = value.to_str() {
                    resp_headers.insert(name.as_str().to_owned(), val_str.to_owned());
                }
            }

            let limit = MAX_RESPONSE_BODY_BYTES + 1;
            let mut buf = Vec::new();
            while let Some(chunk) = resp.chunk().await.map_err(|e| {
                IpcError::new(
                    "network_error",
                    scrub_auth_value(&e.without_url().to_string(), &auth_scrub),
                )
            })? {
                let take = limit.saturating_sub(buf.len()).min(chunk.len());
                buf.extend_from_slice(&chunk[..take]);
                if buf.len() >= limit {
                    break;
                }
            }
            Ok(AuthenticatedFetchResponse {
                status,
                headers: resp_headers,
                body: String::from_utf8_lossy(&buf).into_owned(),
            })
        })?
    }
}

/// Launches the desktop system browser via `tauri-plugin-opener` for loopback PKCE sign-in.
pub struct OpenerBrowserLauncher<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> OpenerBrowserLauncher<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: Runtime> BrowserLauncher for OpenerBrowserLauncher<R> {
    fn open_authorize_url(&self, url: &str) -> Result<(), SessionError> {
        self.app
            .opener()
            .open_url(url, None::<&str>)
            .map_err(|e| SessionError::BrowserLaunchFailed(e.to_string()))
    }
}

/// Unified post-quantum auth and passkey runtime exposed to Tauri commands.
pub trait CharacterKitPqAuthApi: Send + Sync {
    fn pq_auth_start_login(&self) -> Result<SessionSummary, IpcError>;
    fn pq_auth_session_status(&self) -> Result<SessionSummary, IpcError>;
    fn pq_auth_logout(&self) -> Result<LogoutResponse, IpcError>;
    fn pq_auth_fetch_authenticated(
        &self,
        request: AuthenticatedFetchRequest,
    ) -> Result<AuthenticatedFetchResponse, IpcError>;
    fn pq_passkey_available(&self) -> bool;
    fn pq_passkey_register(
        &self,
        options: &PublicKeyCredentialCreationOptionsJson,
    ) -> Result<RegistrationResponseJson, IpcError>;
    fn pq_passkey_authenticate(
        &self,
        options: &PublicKeyCredentialRequestOptionsJson,
    ) -> Result<AuthenticationResponseJson, IpcError>;
}

/// Converts a `PasskeyError` into a structured non-secret `IpcError`.
pub fn passkey_error_to_ipc(err: character_kit_core::pq_auth::PasskeyError) -> IpcError {
    use character_kit_core::pq_auth::PasskeyError;
    let code = match err {
        PasskeyError::InvalidOptions(_) => "invalid_options",
        PasskeyError::InvalidResponse(_) => "invalid_response",
        PasskeyError::UserCancelled => "user_cancelled",
        PasskeyError::NotSupported(_) => "not_supported",
        PasskeyError::NoMatchingCredential => "no_matching_credential",
        PasskeyError::DuplicateCredential => "duplicate_credential",
        PasskeyError::Timeout => "timeout",
        PasskeyError::PlatformError(_) => "platform_error",
    };
    IpcError::new(code, err.to_string())
}

type PlatformBrowserAuth = Option<(Arc<dyn SystemBrowserAuth>, SystemBrowserAuthOptions)>;

/// Platform-conditional auth runtime supporting both desktop loopback PKCE and iOS
/// `ASWebAuthenticationSession` / `ASAuthorizationController`.
pub struct PlatformPqAuthRuntime<S, T, B, C, H> {
    bridge: PqAuthBridge<S, T, B, C, H>,
    browser_auth: PlatformBrowserAuth,
    passkey_provider: Option<Arc<dyn NativePasskeyProvider>>,
}

impl<S, T, B, C, H> PlatformPqAuthRuntime<S, T, B, C, H>
where
    S: SecretStore,
    T: AuthHttpTransport,
    B: BrowserLauncher,
    C: Clock,
    H: AuthenticatedHttpClient,
{
    pub fn new(
        bridge: PqAuthBridge<S, T, B, C, H>,
        browser_auth: PlatformBrowserAuth,
        passkey_provider: Option<Arc<dyn NativePasskeyProvider>>,
    ) -> Self {
        Self { bridge, browser_auth, passkey_provider }
    }
}

struct ArcSystemBrowserAuth(Arc<dyn SystemBrowserAuth>);

impl SystemBrowserAuth for ArcSystemBrowserAuth {
    fn callback_mode(&self) -> character_kit_core::pq_auth::BrowserCallbackMode {
        self.0.callback_mode()
    }

    fn authorize(
        &self,
        request: &character_kit_core::pq_auth::SystemBrowserAuthRequest,
    ) -> Result<character_kit_core::pq_auth::SystemBrowserCallback, SessionError> {
        self.0.authorize(request)
    }
}

impl<S, T, B, C, H> CharacterKitPqAuthApi for PlatformPqAuthRuntime<S, T, B, C, H>
where
    S: SecretStore,
    T: AuthHttpTransport,
    B: BrowserLauncher,
    C: Clock,
    H: AuthenticatedHttpClient,
{
    fn pq_auth_start_login(&self) -> Result<SessionSummary, IpcError> {
        if let Some((ref auth, opts)) = self.browser_auth {
            let adapter = ArcSystemBrowserAuth(Arc::clone(auth));
            self.bridge
                .session_manager()
                .start_login_with_browser_auth(&adapter, opts)
                .map_err(IpcError::from)
        } else {
            self.bridge.pq_auth_start_login()
        }
    }

    fn pq_auth_session_status(&self) -> Result<SessionSummary, IpcError> {
        self.bridge.pq_auth_session_status()
    }

    fn pq_auth_logout(&self) -> Result<LogoutResponse, IpcError> {
        self.bridge.pq_auth_logout()
    }

    fn pq_auth_fetch_authenticated(
        &self,
        request: AuthenticatedFetchRequest,
    ) -> Result<AuthenticatedFetchResponse, IpcError> {
        self.bridge.pq_auth_fetch_authenticated(request)
    }

    fn pq_passkey_available(&self) -> bool {
        self.passkey_provider.as_ref().is_some_and(|p| p.is_available())
    }

    fn pq_passkey_register(
        &self,
        options: &PublicKeyCredentialCreationOptionsJson,
    ) -> Result<RegistrationResponseJson, IpcError> {
        let Some(ref provider) = self.passkey_provider else {
            return Err(IpcError::new(
                "not_supported",
                "Native passkey provider is not configured on this platform",
            ));
        };
        provider.register_passkey(options).map_err(passkey_error_to_ipc)
    }

    fn pq_passkey_authenticate(
        &self,
        options: &PublicKeyCredentialRequestOptionsJson,
    ) -> Result<AuthenticationResponseJson, IpcError> {
        let Some(ref provider) = self.passkey_provider else {
            return Err(IpcError::new(
                "not_supported",
                "Native passkey provider is not configured on this platform",
            ));
        };
        provider.authenticate_passkey(options).map_err(passkey_error_to_ipc)
    }
}

/// Builds the platform-native `CharacterKitPqAuthApi` runtime backed by OS keychain storage.
///
/// On iOS, `mobile_callback` selects `ASWebAuthenticationSession` (Universal Link or custom scheme)
/// and `ios_channel` wires `ASAuthorizationController` passkeys. On desktop, `127.0.0.1` loopback
/// PKCE remains intact.
pub fn build_runtime_for_app<R: Runtime>(
    app: &AppHandle<R>,
    service_id: &str,
    cfg: &PqAuthConfig,
    #[cfg(target_os = "ios")] ios_channel: Option<SharedIosChannel>,
) -> Result<Arc<dyn CharacterKitPqAuthApi>, String> {
    cfg.validate()?;
    let keyring = cfg.build_keyring()?;
    let store = pq_auth_native::OsKeychainSecretStore::new(service_id)
        .map_err(|e| format!("Failed to initialize OS keychain store: {e}"))?;
    let transport = ReqwestAuthHttpTransport::new().map_err(|e| e.to_string())?;
    let launcher = OpenerBrowserLauncher::new(app.clone());
    let session_manager = SessionManager::with_clock(
        cfg.session.clone(),
        keyring,
        store,
        transport,
        launcher,
        SystemClock,
    )
    .map_err(|e| format!("Failed to initialize PQ session manager: {e}"))?;
    let origin_allowlist = OriginAllowlist::new(cfg.allowed_origins.iter().map(String::as_str))
        .map_err(|e| format!("Invalid PQ auth allowed_origins: {e}"))?;
    let http_client = ReqwestProxyHttpClient::new()?;
    let bridge = PqAuthBridge::new(
        PqAuthBridgeConfig { origin_allowlist, ..PqAuthBridgeConfig::default() },
        session_manager,
        http_client,
    );

    #[cfg(target_os = "ios")]
    let (browser_auth, passkey_provider) = {
        let Some(channel) = ios_channel else {
            return Err(String::from(
                "iOS PQ auth requires the pq-auth-tauri Swift plugin channel",
            ));
        };
        let Some(ref callback) = cfg.mobile_callback else {
            return Err(String::from(
                "PqAuthConfig.mobile_callback is required on iOS for ASWebAuthenticationSession",
            ));
        };
        let ios_browser: pq_auth_tauri::IosSystemBrowserAuth<SharedIosChannel> = match callback {
            MobileAuthCallback::UniversalLink { redirect_uri } => {
                pq_auth_tauri::IosSystemBrowserAuth::with_universal_link(
                    channel.clone(),
                    redirect_uri,
                )
                .map_err(|e| e.to_string())?
            }
            MobileAuthCallback::CustomScheme { scheme, redirect_uri } => {
                pq_auth_tauri::IosSystemBrowserAuth::with_custom_scheme(
                    channel.clone(),
                    scheme,
                    redirect_uri,
                )
                .map_err(|e| e.to_string())?
            }
        };
        let ios_passkey: Arc<dyn NativePasskeyProvider> =
            Arc::new(pq_auth_tauri::IosPasskeyProvider::new(channel));
        let opts =
            SystemBrowserAuthOptions { prefers_ephemeral_session: cfg.prefers_ephemeral_session };
        (Some((Arc::new(ios_browser) as Arc<dyn SystemBrowserAuth>, opts)), Some(ios_passkey))
    };

    #[cfg(not(target_os = "ios"))]
    let (browser_auth, passkey_provider): (
        PlatformBrowserAuth,
        Option<Arc<dyn NativePasskeyProvider>>,
    ) = {
        let _ = MobileAuthCallback::validate;
        #[cfg(target_os = "windows")]
        let win_passkey = {
            if url::Url::parse(&cfg.session.issuer).is_ok_and(|u| u.scheme() == "https") {
                pq_auth_tauri::WindowsHelloConfig::new(&cfg.session.issuer).ok().map(|wcfg| {
                    Arc::new(pq_auth_tauri::WindowsHelloPasskeyProvider::new(wcfg))
                        as Arc<dyn NativePasskeyProvider>
                })
            } else {
                None
            }
        };
        #[cfg(not(target_os = "windows"))]
        let win_passkey = None;
        (None, win_passkey)
    };

    Ok(Arc::new(PlatformPqAuthRuntime::new(bridge, browser_auth, passkey_provider)))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use character_kit_core::pq_auth::{
        InMemorySecretStore, MlDsa65Keyring, SessionConfig, TokenEndpointResponse,
        TokenExchangeRequest, TokenRefreshRequest, TokenRevokeRequest, default_pub_key_cred_params,
        has_pq_first_order,
    };
    use ml_dsa::{Keypair, MlDsa65, Seed, Signer, SigningKey};
    use pq_auth_tauri::{
        IOS_COMMAND_AUTHENTICATE_PASSKEY, IOS_COMMAND_CHECK_PASSKEY_AVAILABILITY,
        IOS_COMMAND_REGISTER_PASSKEY, IOS_COMMAND_START_WEB_AUTH, IosPasskeyProvider,
        IosSystemBrowserAuth,
    };
    use serde_json::json;
    use zeroize::Zeroizing;

    use super::*;

    struct FixedClock(i64);

    impl Clock for FixedClock {
        fn now_seconds(&self) -> Result<i64, SessionError> {
            Ok(self.0)
        }
    }

    struct RecordingLauncher(Mutex<Vec<String>>);

    impl BrowserLauncher for RecordingLauncher {
        fn open_authorize_url(&self, url: &str) -> Result<(), SessionError> {
            self.0.lock().unwrap().push(url.to_owned());
            Ok(())
        }
    }

    struct MockProxyClient {
        seen_auth: Mutex<Option<String>>,
    }

    impl AuthenticatedHttpClient for MockProxyClient {
        fn send(&self, request: ProxyWireRequest) -> Result<AuthenticatedFetchResponse, IpcError> {
            *self.seen_auth.lock().unwrap() = Some(request.auth_header_value.as_str().to_owned());
            Ok(AuthenticatedFetchResponse {
                status: 200,
                headers: std::collections::BTreeMap::from([(
                    String::from("content-type"),
                    String::from("application/json"),
                )]),
                body: String::from(r#"{"ok":true}"#),
            })
        }
    }

    struct MockIosChannel {
        commands: Mutex<Vec<String>>,
        captured_nonce: Arc<Mutex<String>>,
        cancel_auth: bool,
    }

    impl IosMobileChannel for MockIosChannel {
        fn invoke_json(
            &self,
            command: &str,
            payload: &serde_json::Value,
        ) -> Result<serde_json::Value, IosChannelError> {
            self.commands.lock().unwrap().push(command.to_owned());
            match command {
                IOS_COMMAND_START_WEB_AUTH => {
                    if self.cancel_auth {
                        return Err(IosChannelError::new("user_cancelled", "cancelled"));
                    }
                    let auth_url = url::Url::parse(
                        payload["authorizeUrl"].as_str().expect("authorizeUrl present"),
                    )
                    .unwrap();
                    let state = auth_url
                        .query_pairs()
                        .find(|(k, _)| k == "state")
                        .map(|(_, v)| v.into_owned())
                        .unwrap();
                    if let Some(nonce) = auth_url
                        .query_pairs()
                        .find(|(k, _)| k == "nonce")
                        .map(|(_, v)| v.into_owned())
                    {
                        *self.captured_nonce.lock().unwrap() = nonce;
                    }
                    Ok(json!({
                        "callbackUrl": format!("https://auth.example.org/native/callback?code=ios-code-1&state={state}")
                    }))
                }
                IOS_COMMAND_CHECK_PASSKEY_AVAILABILITY => {
                    Ok(json!({ "available": true, "platform": "ios" }))
                }
                IOS_COMMAND_REGISTER_PASSKEY => {
                    let params = payload["pubKeyCredParams"].as_array().unwrap();
                    assert_eq!(params[0]["alg"], -49);
                    let id = URL_SAFE_NO_PAD.encode(b"cred-ios-1");
                    Ok(json!({
                        "id": id,
                        "rawId": id,
                        "type": "public-key",
                        "response": {
                            "clientDataJSON": URL_SAFE_NO_PAD.encode(br#"{"type":"webauthn.create"}"#),
                            "attestationObject": URL_SAFE_NO_PAD.encode(b"att-bytes"),
                            "transports": ["internal"]
                        }
                    }))
                }
                IOS_COMMAND_AUTHENTICATE_PASSKEY => {
                    let id = URL_SAFE_NO_PAD.encode(b"cred-ios-1");
                    Ok(json!({
                        "id": id,
                        "rawId": id,
                        "type": "public-key",
                        "response": {
                            "clientDataJSON": URL_SAFE_NO_PAD.encode(br#"{"type":"webauthn.get"}"#),
                            "authenticatorData": URL_SAFE_NO_PAD.encode(b"auth-data"),
                            "signature": URL_SAFE_NO_PAD.encode(b"sig-bytes")
                        }
                    }))
                }
                other => Err(IosChannelError::new("unknown_command", other)),
            }
        }
    }

    fn sign_v2_assertion(sk: &SigningKey<MlDsa65>, payload: serde_json::Value) -> String {
        let p = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let input = format!("v2.ios-kid.{p}");
        let sig = URL_SAFE_NO_PAD.encode(sk.sign(input.as_bytes()).encode().as_slice());
        format!("{input}.{sig}")
    }

    fn sign_id_token(sk: &SigningKey<MlDsa65>, payload: serde_json::Value) -> String {
        let header = json!({ "alg": "ML-DSA-65", "typ": "JWT", "kid": "ios-kid" });
        let h = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).unwrap());
        let p = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let input = format!("{h}.{p}");
        let sig = URL_SAFE_NO_PAD.encode(sk.sign(input.as_bytes()).encode().as_slice());
        format!("{input}.{sig}")
    }

    struct SigningMockTransport {
        sk: SigningKey<MlDsa65>,
        now: i64,
        captured_nonce: Arc<Mutex<String>>,
    }

    impl AuthHttpTransport for SigningMockTransport {
        fn exchange_code(
            &self,
            _req: &TokenExchangeRequest<'_>,
        ) -> Result<TokenEndpointResponse, SessionError> {
            let nonce = self.captured_nonce.lock().unwrap().clone();
            let access = sign_v2_assertion(
                &self.sk,
                json!({
                    "sub": "member-ios",
                    "iss": "https://auth.example.org",
                    "aud": "https://api.example.org",
                    "emailVerified": true,
                    "email": "mobile@example.org",
                    "displayName": "Mobile Member",
                    "scopes": ["openid", "profile", "email"],
                    "jti": "jti-ios-plugin-1",
                    "iat": self.now,
                    "exp": self.now + 600
                }),
            );
            let id_tok = sign_id_token(
                &self.sk,
                json!({
                    "iss": "https://auth.example.org",
                    "aud": "org.example.app",
                    "sub": "member-ios",
                    "iat": self.now,
                    "exp": self.now + 600,
                    "email_verified": true,
                    "email": "mobile@example.org",
                    "name": "Mobile Member",
                    "nonce": nonce
                }),
            );
            Ok(TokenEndpointResponse {
                access_token: Zeroizing::new(access),
                token_type: String::from("Bearer"),
                expires_in: Some(600),
                refresh_token: Some(Zeroizing::new(String::from("rt-hidden"))),
                id_token: Some(Zeroizing::new(id_tok)),
                scope: Some(String::from("openid profile email")),
            })
        }
        fn refresh_token(
            &self,
            _req: &TokenRefreshRequest<'_>,
        ) -> Result<TokenEndpointResponse, SessionError> {
            Err(SessionError::RefreshUnavailable)
        }
        fn revoke_session(&self, _req: &TokenRevokeRequest<'_>) -> Result<(), SessionError> {
            Ok(())
        }
    }

    #[test]
    fn ios_aswebauth_login_passkey_ceremony_and_origin_allowlist_work_without_leaking_tokens() {
        let now = 1_767_000_000i64;
        let seed = Seed::from([9u8; 32]);
        let sk = SigningKey::<MlDsa65>::from_seed(&seed);
        let pub_b64 = URL_SAFE_NO_PAD.encode(sk.verifying_key().encode().as_slice());
        let jwks = json!({
            "keys": [{ "kty": "AKP", "alg": "ML-DSA-65", "use": "sig", "kid": "ios-kid", "pub": pub_b64 }]
        })
        .to_string();

        let captured_nonce = Arc::new(Mutex::new(String::new()));
        let channel = SharedIosChannel(Arc::new(MockIosChannel {
            commands: Mutex::new(Vec::new()),
            captured_nonce: Arc::clone(&captured_nonce),
            cancel_auth: false,
        }));
        let ios_browser = Arc::new(
            IosSystemBrowserAuth::with_universal_link(
                channel.clone(),
                "https://auth.example.org/native/callback",
            )
            .unwrap(),
        ) as Arc<dyn SystemBrowserAuth>;
        let ios_passkey =
            Arc::new(IosPasskeyProvider::new(channel.clone())) as Arc<dyn NativePasskeyProvider>;

        let session_cfg = SessionConfig::new(
            "https://auth.example.org",
            "https://auth.example.org/authorize",
            "https://auth.example.org/token",
            "org.example.app",
            "https://api.example.org",
        );
        let manager = SessionManager::with_clock(
            session_cfg,
            MlDsa65Keyring::from_jwks_json(&jwks).unwrap(),
            InMemorySecretStore::new(),
            SigningMockTransport { sk, now, captured_nonce },
            RecordingLauncher(Mutex::new(Vec::new())),
            FixedClock(now),
        )
        .unwrap();
        let allowlist = OriginAllowlist::new(["https://api.example.org"]).unwrap();
        let bridge = PqAuthBridge::new(
            PqAuthBridgeConfig { origin_allowlist: allowlist, ..PqAuthBridgeConfig::default() },
            manager,
            MockProxyClient { seen_auth: Mutex::new(None) },
        );
        let runtime = PlatformPqAuthRuntime::new(
            bridge,
            Some((ios_browser, SystemBrowserAuthOptions { prefers_ephemeral_session: false })),
            Some(ios_passkey),
        );

        let summary = runtime.pq_auth_start_login().unwrap();
        assert!(summary.authenticated);
        assert_eq!(summary.member_id.as_deref(), Some("member-ios"));
        let summary_json = serde_json::to_string(&summary).unwrap();
        assert!(!summary_json.contains("rt-hidden"));
        assert!(!summary_json.contains("access_token"));

        // Origin allowlist blocks disallowed hosts before calling proxy client.
        let blocked = runtime.pq_auth_fetch_authenticated(AuthenticatedFetchRequest {
            url: String::from("https://evil.example.org/steal"),
            method: HttpMethod::Get,
            headers: std::collections::BTreeMap::new(),
            body: None,
        });
        assert!(blocked.is_err());

        let allowed = runtime
            .pq_auth_fetch_authenticated(AuthenticatedFetchRequest {
                url: String::from("https://api.example.org/profile"),
                method: HttpMethod::Get,
                headers: std::collections::BTreeMap::new(),
                body: None,
            })
            .unwrap();
        assert_eq!(allowed.status, 200);

        // Passkey availability, PQ-first registration, and assertion succeed cleanly.
        assert!(runtime.pq_passkey_available());
        let create_opts = PublicKeyCredentialCreationOptionsJson::new(
            URL_SAFE_NO_PAD.encode(b"challenge-123456"),
            "auth.example.org",
            "Example App",
            "member-ios",
            "member@example.org",
            "Mobile Member",
        );
        assert!(has_pq_first_order(&default_pub_key_cred_params()));
        let reg = runtime.pq_passkey_register(&create_opts).unwrap();
        assert_eq!(reg.kind, "public-key");

        let get_opts = PublicKeyCredentialRequestOptionsJson::new(
            URL_SAFE_NO_PAD.encode(b"challenge-654321"),
            "auth.example.org",
        );
        let auth = runtime.pq_passkey_authenticate(&get_opts).unwrap();
        assert_eq!(auth.kind, "public-key");

        assert!(runtime.pq_auth_logout().unwrap().logged_out);
        assert!(!runtime.pq_auth_session_status().unwrap().authenticated);
    }

    #[test]
    fn ios_aswebauth_cancel_maps_to_login_cancelled() {
        let seed = Seed::from([3u8; 32]);
        let sk = SigningKey::<MlDsa65>::from_seed(&seed);
        let pub_b64 = URL_SAFE_NO_PAD.encode(sk.verifying_key().encode().as_slice());
        let jwks = json!({
            "keys": [{ "kty": "AKP", "alg": "ML-DSA-65", "use": "sig", "kid": "ios-kid", "pub": pub_b64 }]
        })
        .to_string();
        let channel = SharedIosChannel(Arc::new(MockIosChannel {
            commands: Mutex::new(Vec::new()),
            captured_nonce: Arc::new(Mutex::new(String::new())),
            cancel_auth: true,
        }));
        let ios_browser = Arc::new(
            IosSystemBrowserAuth::with_universal_link(
                channel,
                "https://auth.example.org/native/callback",
            )
            .unwrap(),
        ) as Arc<dyn SystemBrowserAuth>;
        let session_cfg = SessionConfig::new(
            "https://auth.example.org",
            "https://auth.example.org/authorize",
            "https://auth.example.org/token",
            "org.example.app",
            "https://api.example.org",
        );
        let manager = SessionManager::with_clock(
            session_cfg,
            MlDsa65Keyring::from_jwks_json(&jwks).unwrap(),
            InMemorySecretStore::new(),
            SigningMockTransport {
                sk,
                now: 1_767_000_000,
                captured_nonce: Arc::new(Mutex::new(String::new())),
            },
            RecordingLauncher(Mutex::new(Vec::new())),
            FixedClock(1_767_000_000),
        )
        .unwrap();
        let bridge = PqAuthBridge::new(
            PqAuthBridgeConfig::default(),
            manager,
            MockProxyClient { seen_auth: Mutex::new(None) },
        );
        let runtime = PlatformPqAuthRuntime::new(
            bridge,
            Some((ios_browser, SystemBrowserAuthOptions::default())),
            None,
        );
        let err = runtime.pq_auth_start_login().unwrap_err();
        assert_eq!(err.code, "login_cancelled");
        assert!(!runtime.pq_passkey_available());
    }
}
