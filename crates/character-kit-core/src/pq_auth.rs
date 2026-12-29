//! Shared post-quantum authentication core adapter backed by `pq-auth-native` (`v0.2.0`).
//!
//! Keeps FIPS 204 `ML-DSA-65` assertion verification, PKCE `S256`, `ZeroizeOnDrop` session storage,
//! and platform-conditional system-browser / passkey contracts behind one reusable module without
//! changing the desktop `127.0.0.1` loopback PKCE flows in [`crate::oauth`].

use std::{fmt, future::Future, time::Duration};

use serde::{Deserialize, Serialize};
use url::Url;
use zeroize::Zeroizing;

#[cfg(feature = "os-keychain")]
pub use pq_auth_native::OsKeychainSecretStore;
pub use pq_auth_native::{
    AuthHttpTransport, AuthenticationResponseJson, BrowserCallbackMode, BrowserLauncher, Clock,
    InMemorySecretStore, LoopbackSystemBrowserAuth, MlDsa65Keyring, MockPasskeyProvider,
    NativePasskeyProvider, PasskeyError, PublicKeyCredentialCreationOptionsJson,
    PublicKeyCredentialRequestOptionsJson, RegistrationResponseJson, SecretStore, SessionConfig,
    SessionError, SessionManager, SessionSummary, SystemBrowserAuth, SystemBrowserAuthOptions,
    SystemBrowserAuthRequest, SystemBrowserCallback, SystemClock, TokenEndpointResponse,
    TokenExchangeRequest, TokenRefreshRequest, TokenRevokeRequest, default_pub_key_cred_params,
    has_pq_first_order, is_valid_custom_scheme_redirect_uri, parse_authorization_callback_url,
    validate_rp_id,
};

const AUTH_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// Maximum UTF-8 bytes accepted from an OAuth/OIDC token endpoint response (64 KiB).
pub const MAX_TOKEN_RESPONSE_BYTES: usize = 64 * 1024;

/// Mobile OAuth/OIDC callback configuration used by iOS `ASWebAuthenticationSession`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum MobileAuthCallback {
    /// HTTPS Universal Link callback (`ASWebAuthenticationSession.Callback.https`, iOS 17.4+).
    UniversalLink { redirect_uri: String },
    /// RFC 8252 reverse-DNS private-use URI scheme fallback (external OAuth/OIDC servers only).
    CustomScheme { scheme: String, redirect_uri: String },
}

impl MobileAuthCallback {
    /// Validates the mobile callback URL rules before configuring `ASWebAuthenticationSession`.
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::UniversalLink { redirect_uri } => {
                let parsed = Url::parse(redirect_uri.trim())
                    .map_err(|_| String::from("universal link redirect_uri is malformed"))?;
                if parsed.scheme() != "https"
                    || parsed.host_str().is_none_or(str::is_empty)
                    || !parsed.username().is_empty()
                    || parsed.password().is_some()
                    || parsed.query().is_some()
                    || parsed.fragment().is_some()
                    || parsed.path().len() <= 1
                {
                    return Err(String::from(
                        "universal link redirect_uri must be a clean https:// URL with a non-root path",
                    ));
                }
                Ok(())
            }
            Self::CustomScheme { scheme, redirect_uri } => {
                if !is_valid_custom_scheme_redirect_uri(scheme.trim(), redirect_uri.trim()) {
                    return Err(String::from(
                        "custom scheme callback must use a valid RFC 8252 reverse-DNS scheme and path",
                    ));
                }
                Ok(())
            }
        }
    }
}

/// App-supplied post-quantum authentication configuration for desktop and iOS shells.
#[derive(Clone)]
pub struct PqAuthConfig {
    pub session: SessionConfig,
    pub jwks_json: Option<String>,
    pub jwks_uri: Option<String>,
    pub allowed_origins: Vec<String>,
    pub mobile_callback: Option<MobileAuthCallback>,
    pub prefers_ephemeral_session: bool,
    pub passkey_rp_id: Option<String>,
}

impl fmt::Debug for PqAuthConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PqAuthConfig")
            .field("issuer", &self.session.issuer)
            .field("client_id", &self.session.client_id)
            .field("audience", &self.session.audience)
            .field("has_jwks_json", &self.jwks_json.is_some())
            .field("has_jwks_uri", &self.jwks_uri.is_some())
            .field("allowed_origin_count", &self.allowed_origins.len())
            .field("mobile_callback", &self.mobile_callback)
            .field("prefers_ephemeral_session", &self.prefers_ephemeral_session)
            .field("passkey_rp_id", &self.passkey_rp_id)
            .finish()
    }
}

impl PqAuthConfig {
    /// Validates session endpoints, JWKS inputs, mobile callbacks, allowed origins, and RP ID.
    pub fn validate(&self) -> Result<(), String> {
        self.session.validate().map_err(|e| e.to_string())?;
        if let Some(ref callback) = self.mobile_callback {
            callback.validate()?;
        }
        if let Some(ref rp_id) = self.passkey_rp_id {
            validate_rp_id(rp_id.trim()).map_err(|e| e.to_string())?;
        }
        if let Some(ref uri) = self.jwks_uri {
            let parsed =
                Url::parse(uri.trim()).map_err(|_| String::from("jwks_uri is malformed"))?;
            let is_loopback_http = self.session.allow_http_loopback
                && parsed.scheme() == "http"
                && parsed
                    .host_str()
                    .is_some_and(|h| matches!(h, "127.0.0.1" | "localhost" | "[::1]"));
            if (parsed.scheme() != "https" && !is_loopback_http)
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.fragment().is_some()
            {
                return Err(String::from(
                    "jwks_uri must use https:// without credentials or fragments",
                ));
            }
        }
        for origin in &self.allowed_origins {
            let parsed = Url::parse(origin.trim())
                .map_err(|_| format!("invalid allowed origin: {origin}"))?;
            if parsed.scheme() != "https"
                || parsed.host_str().is_none_or(str::is_empty)
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || (parsed.path() != "/" && !parsed.path().is_empty())
                || parsed.query().is_some()
                || parsed.fragment().is_some()
                || origin.contains('*')
            {
                return Err(format!("allowed origin must be a bare https:// origin: {origin}"));
            }
        }
        if self.jwks_json.is_some() {
            let _ = self.build_keyring()?;
        }
        Ok(())
    }

    /// Parses the configured `ML-DSA-65` public-key JWKS JSON into a verifier keyring.
    pub fn build_keyring(&self) -> Result<MlDsa65Keyring, String> {
        let raw = self.jwks_json.as_deref().ok_or_else(|| {
            String::from("PqAuthConfig.jwks_json is required to build an ML-DSA-65 keyring")
        })?;
        MlDsa65Keyring::from_jwks_json(raw).map_err(|e| format!("Invalid ML-DSA-65 JWKS: {e}"))
    }
}

#[derive(Deserialize)]
struct OAuthTokenPayload {
    access_token: Option<String>,
    token_type: Option<String>,
    expires_in: Option<i64>,
    refresh_token: Option<String>,
    id_token: Option<String>,
    scope: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

fn scrub_secrets(raw: &str, secrets: &[&str]) -> String {
    let mut out = raw.to_owned();
    for secret in secrets {
        if !secret.is_empty() {
            out = out.replace(secret, "[REDACTED]");
        }
    }
    out
}

/// Runs an async future on a dedicated isolated single-threaded Tokio runtime.
///
/// Must be called from a blocking/non-async thread (for example inside `spawn_blocking`).
/// Never reuses `Handle::try_current().block_on(...)`, avoiding panics in async contexts and
/// scheduler contention on outer `current_thread` runtimes.
pub fn run_blocking_io<F: Future>(fut: F) -> Result<F::Output, String> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("runtime init failed: {e}"))?;
    Ok(rt.block_on(fut))
}

/// Blocking `AuthHttpTransport` backed by `reqwest` with OS native TLS and redirects disabled.
///
/// Safe to invoke from `spawn_blocking` worker threads on macOS, Windows, Linux, and iOS.
#[derive(Clone)]
pub struct ReqwestAuthHttpTransport {
    client: reqwest::Client,
}

impl fmt::Debug for ReqwestAuthHttpTransport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReqwestAuthHttpTransport").finish_non_exhaustive()
    }
}

impl ReqwestAuthHttpTransport {
    /// Creates a no-redirect `reqwest` transport using the OS native TLS stack.
    pub fn new() -> Result<Self, SessionError> {
        let client = reqwest::Client::builder()
            .timeout(AUTH_HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| SessionError::TransportFailed(format!("HTTP client init failed: {e}")))?;
        Ok(Self { client })
    }

    /// Wraps an already-configured `reqwest::Client`.
    ///
    /// Callers must configure a request timeout and `reqwest::redirect::Policy::none()` to
    /// prevent hanging calls and redirect-based credential/SSRF leakage.
    pub fn with_client(client: reqwest::Client) -> Self {
        Self { client }
    }

    fn post_token_form(
        &self,
        endpoint: &str,
        form: &[(&str, &str)],
        secrets: &[&str],
    ) -> Result<TokenEndpointResponse, SessionError> {
        let client = self.client.clone();
        let url = endpoint.to_owned();
        let owned_form: Vec<(String, String)> =
            form.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        let (status, text) = run_blocking_io(async move {
            let mut resp = client
                .post(&url)
                .form(&owned_form)
                .send()
                .await
                .map_err(|e| SessionError::TransportFailed(e.without_url().to_string()))?;
            let status = resp.status().as_u16();
            let mut buf = Vec::new();
            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|e| SessionError::TransportFailed(e.without_url().to_string()))?
            {
                if buf.len().saturating_add(chunk.len()) > MAX_TOKEN_RESPONSE_BYTES {
                    return Err(SessionError::InvalidTokenResponse(String::from(
                        "response body exceeds maximum size",
                    )));
                }
                buf.extend_from_slice(&chunk);
            }
            let text = String::from_utf8(buf).map_err(|_| {
                SessionError::InvalidTokenResponse(String::from("malformed UTF-8 response body"))
            })?;
            Ok::<_, SessionError>((status, text))
        })
        .map_err(SessionError::TransportFailed)?
        .map_err(|err| match err {
            SessionError::TransportFailed(msg) => {
                SessionError::TransportFailed(scrub_secrets(&msg, secrets))
            }
            other => other,
        })?;

        if !(200..300).contains(&status) {
            let err_detail = serde_json::from_str::<OAuthTokenPayload>(&text)
                .ok()
                .and_then(|p| p.error_description.or(p.error))
                .unwrap_or_else(|| format!("HTTP {status}"));
            return Err(SessionError::InvalidTokenResponse(scrub_secrets(&err_detail, secrets)));
        }

        let parsed: OAuthTokenPayload = serde_json::from_str(&text)
            .map_err(|_| SessionError::InvalidTokenResponse(String::from("malformed JSON body")))?;
        let access_token = parsed.access_token.filter(|v| !v.is_empty()).ok_or_else(|| {
            SessionError::InvalidTokenResponse(String::from("missing access_token"))
        })?;
        let token_type = parsed.token_type.unwrap_or_else(|| String::from("Bearer"));

        Ok(TokenEndpointResponse {
            access_token: Zeroizing::new(access_token),
            token_type,
            expires_in: parsed.expires_in,
            refresh_token: parsed.refresh_token.filter(|v| !v.is_empty()).map(Zeroizing::new),
            id_token: parsed.id_token.filter(|v| !v.is_empty()).map(Zeroizing::new),
            scope: parsed.scope.filter(|v| !v.is_empty()),
        })
    }

    fn post_revoke_form(
        &self,
        endpoint: &str,
        client_id: &str,
        token: &str,
        secrets: &[&str],
    ) -> Result<(), SessionError> {
        let client = self.client.clone();
        let url = endpoint.to_owned();
        let form = vec![
            (String::from("token"), token.to_owned()),
            (String::from("client_id"), client_id.to_owned()),
        ];
        let status = run_blocking_io(async move {
            let resp = client
                .post(&url)
                .form(&form)
                .send()
                .await
                .map_err(|e| e.without_url().to_string())?;
            Ok::<_, String>(resp.status().as_u16())
        })
        .map_err(SessionError::TransportFailed)?
        .map_err(|msg| SessionError::TransportFailed(scrub_secrets(&msg, secrets)))?;

        if (200..300).contains(&status) {
            Ok(())
        } else {
            Err(SessionError::TransportFailed(format!("revocation failed (HTTP {status})")))
        }
    }
}

impl AuthHttpTransport for ReqwestAuthHttpTransport {
    fn exchange_code(
        &self,
        request: &TokenExchangeRequest<'_>,
    ) -> Result<TokenEndpointResponse, SessionError> {
        let form = [
            ("grant_type", "authorization_code"),
            ("code", request.code),
            ("redirect_uri", request.redirect_uri),
            ("client_id", request.client_id),
            ("code_verifier", request.code_verifier),
        ];
        self.post_token_form(request.token_endpoint, &form, &[request.code, request.code_verifier])
    }

    fn refresh_token(
        &self,
        request: &TokenRefreshRequest<'_>,
    ) -> Result<TokenEndpointResponse, SessionError> {
        let scope_joined = request.scopes.map(|s| s.join(" "));
        let mut form = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", request.refresh_token),
            ("client_id", request.client_id),
        ];
        if let Some(ref scope_val) = scope_joined {
            form.push(("scope", scope_val.as_str()));
        }
        self.post_token_form(request.token_endpoint, &form, &[request.refresh_token])
    }

    fn revoke_session(&self, request: &TokenRevokeRequest<'_>) -> Result<(), SessionError> {
        let secrets: Vec<&str> =
            [Some(request.access_token), request.refresh_token].into_iter().flatten().collect();
        let mut first_err = self
            .post_revoke_form(
                request.revocation_endpoint,
                request.client_id,
                request.access_token,
                &secrets,
            )
            .err();
        if let Some(refresh_token) = request.refresh_token
            && let Err(err) = self.post_revoke_form(
                request.revocation_endpoint,
                request.client_id,
                refresh_token,
                &secrets,
            )
            && first_err.is_none()
        {
            first_err = Some(err);
        }
        match first_err {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }
}

/// Non-serializable bundle of freshly minted post-quantum room auth secrets.
///
/// Raw values are zeroized on drop and redacted from `Debug`. Never serialize or return them
/// to a WebView; pass only to native `cloudflare::Api::set_secrets`.
pub struct MintedPqSecrets {
    kid: String,
    signing_seed_v2: Zeroizing<String>,
    kem_private_seed_v1: Zeroizing<String>,
    password_pepper: Zeroizing<String>,
    verify_keys_v2_jwks: Zeroizing<String>,
}

impl fmt::Debug for MintedPqSecrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MintedPqSecrets")
            .field("kid", &self.kid)
            .field("signing_seed_v2", &"[REDACTED]")
            .field("kem_private_seed_v1", &"[REDACTED]")
            .field("password_pepper", &"[REDACTED]")
            .field("verify_keys_v2_jwks", &"[PUBLIC_JWKS]")
            .finish()
    }
}

/// Safe non-secret metadata describing minted PQ secrets (safe for approval UI and IPC results).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MintedPqSummary {
    pub kid: String,
    pub primary_secret_names: Vec<String>,
    pub verifier_secret_names: Vec<String>,
}

impl MintedPqSecrets {
    /// Returns the secret key/value pairs for the primary signing/auth Worker.
    pub fn primary_secrets(&self) -> Vec<(&str, &str)> {
        vec![
            ("PQ_SIGNING_SEED_V2", self.signing_seed_v2.as_str()),
            ("PQ_KEM_PRIVATE_SEED_V1", self.kem_private_seed_v1.as_str()),
            ("PASSWORD_PEPPER", self.password_pepper.as_str()),
        ]
    }

    /// Returns only the public JWKS verification key secret for verifier (e.g. MCP) Workers.
    pub fn verifier_secrets(&self) -> Vec<(&str, &str)> {
        vec![("PQ_VERIFY_KEYS_V2", self.verify_keys_v2_jwks.as_str())]
    }

    /// Returns the public JWKS JSON string (`PQ_VERIFY_KEYS_V2`).
    pub fn verify_keys_jwks(&self) -> &str {
        self.verify_keys_v2_jwks.as_str()
    }

    /// Returns metadata-only summary containing key id and secret names (never values).
    pub fn public_summary(&self) -> MintedPqSummary {
        MintedPqSummary {
            kid: self.kid.clone(),
            primary_secret_names: vec![
                String::from("PQ_SIGNING_SEED_V2"),
                String::from("PQ_KEM_PRIVATE_SEED_V1"),
                String::from("PASSWORD_PEPPER"),
            ],
            verifier_secret_names: vec![String::from("PQ_VERIFY_KEYS_V2")],
        }
    }
}

/// Mints a fresh FIPS 204 `ML-DSA-65` signing seed, derived public JWKS (`PQ_VERIFY_KEYS_V2`),
/// 64-byte `ML-KEM-768` private seed, and 32-byte `PASSWORD_PEPPER` using OS CSPRNG.
pub fn mint_pq_secrets(kid: &str) -> Result<MintedPqSecrets, String> {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ml_dsa::{Keypair, MlDsa65, Seed, SigningKey};

    let clean_kid = kid.trim();
    if clean_kid.is_empty()
        || clean_kid.len() > 64
        || !clean_kid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(String::from("Invalid PQ signing key id (1..=64 [A-Za-z0-9_-])"));
    }

    let mut dsa_seed_bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *dsa_seed_bytes).map_err(|e| format!("CSPRNG failed: {e}"))?;
    let mut kem_seed_bytes = Zeroizing::new([0u8; 64]);
    getrandom::fill(&mut *kem_seed_bytes).map_err(|e| format!("CSPRNG failed: {e}"))?;
    let mut pepper_bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *pepper_bytes).map_err(|e| format!("CSPRNG failed: {e}"))?;

    let seed = Seed::from(*dsa_seed_bytes);
    let sk = SigningKey::<MlDsa65>::from_seed(&seed);
    let pub_bytes = sk.verifying_key().encode();
    let pub_b64 = URL_SAFE_NO_PAD.encode(pub_bytes.as_slice());

    let jwks = serde_json::json!({
        "keys": [{
            "kty": "AKP",
            "alg": "ML-DSA-65",
            "use": "sig",
            "kid": clean_kid,
            "pub": pub_b64,
        }]
    });

    Ok(MintedPqSecrets {
        kid: clean_kid.to_owned(),
        signing_seed_v2: Zeroizing::new(URL_SAFE_NO_PAD.encode(*dsa_seed_bytes)),
        kem_private_seed_v1: Zeroizing::new(URL_SAFE_NO_PAD.encode(*kem_seed_bytes)),
        password_pepper: Zeroizing::new(URL_SAFE_NO_PAD.encode(*pepper_bytes)),
        verify_keys_v2_jwks: Zeroizing::new(jwks.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ml_dsa::{Keypair, MlDsa65, Seed, Signer, SigningKey};
    use serde_json::json;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    struct FixedClock(i64);

    impl Clock for FixedClock {
        fn now_seconds(&self) -> Result<i64, SessionError> {
            Ok(self.0)
        }
    }

    struct NoopLauncher;

    impl BrowserLauncher for NoopLauncher {
        fn open_authorize_url(&self, _url: &str) -> Result<(), SessionError> {
            Ok(())
        }
    }

    fn sign_v2_assertion(
        signing_key: &SigningKey<MlDsa65>,
        kid: &str,
        payload: serde_json::Value,
    ) -> String {
        let p_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let signing_input = format!("v2.{kid}.{p_b64}");
        let sig = signing_key.sign(signing_input.as_bytes());
        let s_b64 = URL_SAFE_NO_PAD.encode(sig.encode().as_slice());
        format!("{signing_input}.{s_b64}")
    }

    fn sign_oidc_id_token(
        signing_key: &SigningKey<MlDsa65>,
        kid: &str,
        payload: serde_json::Value,
    ) -> String {
        let header = json!({
            "alg": "ML-DSA-65",
            "typ": "JWT",
            "kid": kid,
        });
        let h_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).unwrap());
        let p_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let signing_input = format!("{h_b64}.{p_b64}");
        let sig = signing_key.sign(signing_input.as_bytes());
        let s_b64 = URL_SAFE_NO_PAD.encode(sig.encode().as_slice());
        format!("{signing_input}.{s_b64}")
    }

    fn test_keypair_and_jwks() -> (SigningKey<MlDsa65>, String) {
        let seed = Seed::from([7u8; 32]);
        let sk = SigningKey::<MlDsa65>::from_seed(&seed);
        let pub_b64 = URL_SAFE_NO_PAD.encode(sk.verifying_key().encode().as_slice());
        let jwks = json!({
            "keys": [{
                "kty": "AKP",
                "alg": "ML-DSA-65",
                "use": "sig",
                "kid": "test-kid-1",
                "pub": pub_b64,
            }]
        })
        .to_string();
        (sk, jwks)
    }

    fn spawn_mock_oauth_server(
        responses: Vec<(String, String)>,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen);
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = std_listener.local_addr().unwrap();
        std_listener.set_nonblocking(true).unwrap();

        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let listener = TcpListener::from_std(std_listener).unwrap();
                for (status, body) in responses {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap();
                    seen_clone.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).into_owned());
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            });
        });
        (format!("http://{addr}"), seen)
    }

    #[test]
    fn validates_mobile_callbacks_and_pq_auth_config() {
        let (_, jwks_json) = test_keypair_and_jwks();
        let ul = MobileAuthCallback::UniversalLink {
            redirect_uri: String::from("https://auth.example.org/native/callback"),
        };
        assert!(ul.validate().is_ok());

        let cs = MobileAuthCallback::CustomScheme {
            scheme: String::from("org.example.app"),
            redirect_uri: String::from("org.example.app:/callback"),
        };
        assert!(cs.validate().is_ok());

        for bad in [
            MobileAuthCallback::UniversalLink {
                redirect_uri: String::from("http://auth.example.org/callback"),
            },
            MobileAuthCallback::UniversalLink {
                redirect_uri: String::from("https://auth.example.org"),
            },
            MobileAuthCallback::UniversalLink {
                redirect_uri: String::from("https://auth.example.org/"),
            },
            MobileAuthCallback::UniversalLink {
                redirect_uri: String::from("https://user:pass@auth.example.org/callback"),
            },
            MobileAuthCallback::UniversalLink {
                redirect_uri: String::from("https://auth.example.org/callback?foo=1"),
            },
            MobileAuthCallback::UniversalLink {
                redirect_uri: String::from("https://auth.example.org/callback#frag"),
            },
            MobileAuthCallback::CustomScheme {
                scheme: String::from("https"),
                redirect_uri: String::from("https:/callback"),
            },
        ] {
            assert!(bad.validate().is_err(), "expected {bad:?} to fail validation");
        }

        let session = SessionConfig::new(
            "https://auth.example.org",
            "https://auth.example.org/authorize",
            "https://auth.example.org/token",
            "org.example.app",
            "https://api.example.org",
        );
        let cfg = PqAuthConfig {
            session,
            jwks_json: Some(jwks_json),
            jwks_uri: Some(String::from("https://auth.example.org/.well-known/jwks.json")),
            allowed_origins: vec![String::from("https://api.example.org")],
            mobile_callback: Some(ul),
            prefers_ephemeral_session: false,
            passkey_rp_id: Some(String::from("auth.example.org")),
        };
        cfg.validate().unwrap();
        assert!(!format!("{cfg:?}").contains("test-kid-1"));
    }

    #[test]
    fn reqwest_transport_and_browser_auth_login_verify_mldsa65_and_scrub_secrets() {
        let now = 1_767_000_000i64;
        let (sk, jwks_json) = test_keypair_and_jwks();
        let issuer = "http://127.0.0.1:9999";

        let access_v2 = sign_v2_assertion(
            &sk,
            "test-kid-1",
            json!({
                "sub": "member-123",
                "iss": issuer,
                "aud": "https://api.example.org",
                "emailVerified": true,
                "email": "member@example.org",
                "displayName": "Example Member",
                "scopes": ["openid", "profile", "email"],
                "jti": "jti-1",
                "iat": now,
                "exp": now + 600
            }),
        );

        let access_refresh = sign_v2_assertion(
            &sk,
            "test-kid-1",
            json!({
                "sub": "member-123",
                "iss": issuer,
                "aud": "https://api.example.org",
                "emailVerified": true,
                "email": "member@example.org",
                "displayName": "Example Member",
                "scopes": ["openid", "profile", "email"],
                "jti": "jti-2",
                "iat": now,
                "exp": now + 1200
            }),
        );

        // Exercise transport directly: exchange, refresh, revoke, oversized body cap, and error scrubbing.
        let oversized_body = "x".repeat(MAX_TOKEN_RESPONSE_BYTES + 128);
        let (base, seen) = spawn_mock_oauth_server(vec![
            (
                String::from("200 OK"),
                json!({
                    "access_token": access_v2,
                    "token_type": "Bearer",
                    "expires_in": 600,
                    "refresh_token": "rt-secret-1",
                    "scope": "openid profile email"
                })
                .to_string(),
            ),
            (
                String::from("200 OK"),
                json!({
                    "access_token": access_refresh,
                    "token_type": "Bearer",
                    "expires_in": 1200,
                    "refresh_token": "rt-secret-2"
                })
                .to_string(),
            ),
            (
                String::from("400 Bad Request"),
                json!({
                    "error": "invalid_grant",
                    "error_description": "leaked rt-secret-2 rejected"
                })
                .to_string(),
            ),
            (String::from("200 OK"), oversized_body),
            (String::from("500 Internal Server Error"), String::from("{}")),
            (String::from("200 OK"), String::from("{}")),
        ]);

        let transport = ReqwestAuthHttpTransport::new().unwrap();
        let exchanged = transport
            .exchange_code(&TokenExchangeRequest {
                token_endpoint: &format!("{base}/token"),
                client_id: "org.example.app",
                code: "code-1",
                redirect_uri: "https://auth.example.org/native/callback",
                code_verifier: "verifier-1",
            })
            .unwrap();
        assert_eq!(exchanged.token_type, "Bearer");
        assert_eq!(exchanged.refresh_token.as_deref().map(String::as_str), Some("rt-secret-1"));

        let refreshed = transport
            .refresh_token(&TokenRefreshRequest {
                token_endpoint: &format!("{base}/token"),
                client_id: "org.example.app",
                refresh_token: "rt-secret-1",
                scopes: None,
            })
            .unwrap();
        assert_eq!(refreshed.refresh_token.as_deref().map(String::as_str), Some("rt-secret-2"));

        let err = transport
            .refresh_token(&TokenRefreshRequest {
                token_endpoint: &format!("{base}/token"),
                client_id: "org.example.app",
                refresh_token: "rt-secret-2",
                scopes: None,
            })
            .unwrap_err();
        assert!(!err.to_string().contains("rt-secret-2"));
        assert!(err.to_string().contains("[REDACTED]"));

        let oversize_err = transport
            .refresh_token(&TokenRefreshRequest {
                token_endpoint: &format!("{base}/token"),
                client_id: "org.example.app",
                refresh_token: "rt-secret-2",
                scopes: None,
            })
            .unwrap_err();
        assert!(matches!(oversize_err, SessionError::InvalidTokenResponse(_)));

        let revoke_err = transport
            .revoke_session(&TokenRevokeRequest {
                revocation_endpoint: &format!("{base}/revoke"),
                client_id: "org.example.app",
                access_token: "at-1",
                refresh_token: Some("rt-secret-2"),
            })
            .unwrap_err();
        assert!(revoke_err.to_string().contains("500"));
        assert_eq!(seen.lock().unwrap().len(), 6);

        // Exercise SessionManager::start_login_with_browser_auth with real ML-DSA-65 tokens.
        struct SigningTransport {
            sk: ml_dsa::SigningKey<MlDsa65>,
            issuer: String,
            now: i64,
            nonce: String,
        }

        impl AuthHttpTransport for SigningTransport {
            fn exchange_code(
                &self,
                _request: &TokenExchangeRequest<'_>,
            ) -> Result<TokenEndpointResponse, SessionError> {
                let access = sign_v2_assertion(
                    &self.sk,
                    "test-kid-1",
                    json!({
                        "sub": "member-ios-1",
                        "iss": self.issuer,
                        "aud": "https://api.example.org",
                        "emailVerified": true,
                        "email": "ios@example.org",
                        "displayName": "iOS Member",
                        "scopes": ["openid", "profile", "email"],
                        "jti": "jti-ios-1",
                        "iat": self.now,
                        "exp": self.now + 600
                    }),
                );
                let id_tok = sign_oidc_id_token(
                    &self.sk,
                    "test-kid-1",
                    json!({
                        "iss": self.issuer,
                        "aud": "org.example.app",
                        "sub": "member-ios-1",
                        "iat": self.now,
                        "exp": self.now + 600,
                        "email_verified": true,
                        "email": "ios@example.org",
                        "name": "iOS Member",
                        "nonce": self.nonce
                    }),
                );
                Ok(TokenEndpointResponse {
                    access_token: Zeroizing::new(access),
                    token_type: String::from("Bearer"),
                    expires_in: Some(600),
                    refresh_token: Some(Zeroizing::new(String::from("rt-ios-1"))),
                    id_token: Some(Zeroizing::new(id_tok)),
                    scope: Some(String::from("openid profile email")),
                })
            }

            fn refresh_token(
                &self,
                _request: &TokenRefreshRequest<'_>,
            ) -> Result<TokenEndpointResponse, SessionError> {
                Err(SessionError::RefreshUnavailable)
            }

            fn revoke_session(
                &self,
                _request: &TokenRevokeRequest<'_>,
            ) -> Result<(), SessionError> {
                Ok(())
            }
        }

        let captured_nonce = Arc::new(Mutex::new(String::new()));
        let captured_nonce_clone = Arc::clone(&captured_nonce);
        struct NonceCapturingAuth {
            redirect_uri: String,
            captured_nonce: Arc<Mutex<String>>,
        }
        impl SystemBrowserAuth for NonceCapturingAuth {
            fn callback_mode(&self) -> BrowserCallbackMode {
                BrowserCallbackMode::UniversalLink { redirect_uri: self.redirect_uri.clone() }
            }
            fn authorize(
                &self,
                request: &SystemBrowserAuthRequest,
            ) -> Result<SystemBrowserCallback, SessionError> {
                if let Some(ref n) = request.nonce {
                    *self.captured_nonce.lock().unwrap() = n.as_str().to_owned();
                }
                Ok(SystemBrowserCallback::new(
                    Zeroizing::new(String::from("ios-code")),
                    request.state.clone(),
                    self.redirect_uri.clone(),
                ))
            }
        }

        let mut session_cfg = SessionConfig::new(
            issuer,
            format!("{issuer}/authorize"),
            format!("{issuer}/token"),
            "org.example.app",
            "https://api.example.org",
        );
        session_cfg.allow_http_loopback = true;

        let keyring = MlDsa65Keyring::from_jwks_json(&jwks_json).unwrap();
        let store = InMemorySecretStore::new();
        let browser_auth = NonceCapturingAuth {
            redirect_uri: String::from("https://auth.example.org/native/callback"),
            captured_nonce: captured_nonce_clone,
        };

        // Pass dynamic nonce through a wrapper that reads captured_nonce at exchange time.
        struct DynamicNonceTransport {
            sk: ml_dsa::SigningKey<MlDsa65>,
            issuer: String,
            now: i64,
            captured_nonce: Arc<Mutex<String>>,
        }
        impl AuthHttpTransport for DynamicNonceTransport {
            fn exchange_code(
                &self,
                req: &TokenExchangeRequest<'_>,
            ) -> Result<TokenEndpointResponse, SessionError> {
                let inner = SigningTransport {
                    sk: self.sk.clone(),
                    issuer: self.issuer.clone(),
                    now: self.now,
                    nonce: self.captured_nonce.lock().unwrap().clone(),
                };
                inner.exchange_code(req)
            }
            fn refresh_token(
                &self,
                req: &TokenRefreshRequest<'_>,
            ) -> Result<TokenEndpointResponse, SessionError> {
                Err(SessionError::TransportFailed(format!("unused: {}", req.client_id)))
            }
            fn revoke_session(&self, _req: &TokenRevokeRequest<'_>) -> Result<(), SessionError> {
                Ok(())
            }
        }

        let manager = SessionManager::with_clock(
            session_cfg,
            keyring,
            store,
            DynamicNonceTransport { sk, issuer: issuer.to_owned(), now, captured_nonce },
            NoopLauncher,
            FixedClock(now),
        )
        .unwrap();

        let summary = manager
            .start_login_with_browser_auth(
                &browser_auth,
                SystemBrowserAuthOptions { prefers_ephemeral_session: true },
            )
            .unwrap();
        assert!(summary.authenticated);
        assert_eq!(summary.member_id.as_deref(), Some("member-ios-1"));
        assert_eq!(summary.display_name.as_deref(), Some("iOS Member"));
        assert!(manager.session_status().unwrap().authenticated);
        assert!(!format!("{summary:?}").contains("rt-ios-1"));
        manager.logout().unwrap();
        assert!(!manager.session_status().unwrap().authenticated);
    }

    #[test]
    fn mint_pq_secrets_round_trips_ml_dsa_65_jwks_and_redacts_debug() {
        let minted = mint_pq_secrets("dsa-v2-primary").unwrap();
        let primary = minted.primary_secrets();
        assert_eq!(primary.len(), 3);
        let dsa_seed_b64 = primary[0].1;
        let kem_seed_b64 = primary[1].1;
        let pepper_b64 = primary[2].1;
        assert_eq!(URL_SAFE_NO_PAD.decode(dsa_seed_b64).unwrap().len(), 32);
        assert_eq!(URL_SAFE_NO_PAD.decode(kem_seed_b64).unwrap().len(), 64);
        assert_eq!(URL_SAFE_NO_PAD.decode(pepper_b64).unwrap().len(), 32);

        let dbg = format!("{minted:?}");
        assert!(dbg.contains("[REDACTED]"));
        assert!(!dbg.contains(dsa_seed_b64));
        assert!(!dbg.contains(kem_seed_b64));
        assert!(!dbg.contains(pepper_b64));

        let verifier = minted.verifier_secrets();
        assert_eq!(verifier.len(), 1);
        assert_eq!(verifier[0].0, "PQ_VERIFY_KEYS_V2");
        let jwks: serde_json::Value = serde_json::from_str(verifier[0].1).unwrap();
        let key = &jwks["keys"][0];
        assert_eq!(key["kty"], "AKP");
        assert_eq!(key["alg"], "ML-DSA-65");
        assert_eq!(key["kid"], "dsa-v2-primary");
        let pub_raw = URL_SAFE_NO_PAD.decode(key["pub"].as_str().unwrap()).unwrap();
        let seed_arr: [u8; 32] = URL_SAFE_NO_PAD.decode(dsa_seed_b64).unwrap().try_into().unwrap();
        let sk = SigningKey::<MlDsa65>::from_seed(&Seed::from(seed_arr));
        assert_eq!(pub_raw.as_slice(), sk.verifying_key().encode().as_slice());

        let summary = minted.public_summary();
        assert_eq!(summary.kid, "dsa-v2-primary");
        assert_eq!(summary.verifier_secret_names, vec!["PQ_VERIFY_KEYS_V2"]);
        assert!(mint_pq_secrets("bad kid!").is_err());
    }
}
