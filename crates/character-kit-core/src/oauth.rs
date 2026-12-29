//! Loopback sign-in: OAuth 2.0 Authorization Code with PKCE (S256) for a public desktop client with no secret.
//!
//! The redirect goes to a listener on 127.0.0.1 that lives only while one sign-in waits (RFC 8252, section 7.3).
//! The token stays in native memory: [`Token`] never prints its value, and no function here hands it to a web layer.
//! Each app passes in its own [`Provider`], with its own public client id, and its own name for the callback page.

use std::{
    fmt,
    net::Ipv4Addr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{Semaphore, mpsc, oneshot},
};

/// How long one sign-in waits for the person to finish in the browser.
pub const WAIT: Duration = Duration::from_secs(10 * 60);
/// How long one browser connection may take to send its request.
const READ: Duration = Duration::from_secs(10);
/// Browser connections served at once; more are closed at once.
const CONNECTIONS: usize = 16;
/// Failed accepts in a row before the sign-in gives up, 100 ms apart.
const ACCEPT_FAILURES: u32 = 20;
/// The callback page's headers: no caching, no scripts, no sniffing and no referrer.
const HEADERS: &str = "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n\
    Content-Security-Policy: default-src 'none'\r\nX-Content-Type-Options: nosniff\r\n\
    Referrer-Policy: no-referrer\r\nConnection: close\r\n";

/// One OAuth provider's endpoints and the app's public client id. A desktop app ships no client secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Provider {
    /// The provider's name, as the callback page and the error words show it.
    pub name: String,
    /// The consent page.
    pub authorize_url: String,
    /// The token endpoint.
    pub token_url: String,
    /// The revocation endpoint (RFC 7009), or None when the provider has none.
    pub revoke_url: Option<String>,
    /// The app's public client id, from the app's own config.
    pub client_id: String,
    /// The scope the app asks for.
    pub scope: String,
    /// `error` values on the callback that mean the person clicked Deny.
    pub denied_codes: Vec<String>,
    /// The token lifetime in seconds when the token answer carries none.
    pub default_expires_in: u64,
}

/// Verified Cloudflare self-managed OAuth scope IDs (`GET /client/v4/oauth/scopes`, verified `2026-12-29`).
///
/// Cloudflare marks scope optionality at OAuth client registration time (`optional_scopes` as a
/// subset of `scopes` in Dashboard or `POST /accounts/{account_id}/oauth_clients`, GA `2026-08-20`).
/// At authorization time, the client requests all required and optional scopes in the
/// space-separated `scope` query parameter; users may decline optional scopes on the consent
/// screen, and Cloudflare returns the actually granted subset in the token response `scope` field.
pub mod cloudflare_scopes {
    /// Read account metadata and IDs (`account_and_billing`).
    pub const ACCOUNT_SETTINGS_READ: &str = "account-settings.read";
    /// Full Workers Scripts admin access required to create, deploy, and remove Workers (`developer_platform`).
    pub const WORKERS_ADMIN: &str = "workers-scripts.admin";
    /// Read-only Workers Scripts access (`developer_platform`).
    pub const WORKERS_READ: &str = "workers-scripts.read";
    /// Write Workers Scripts access (`developer_platform`).
    pub const WORKERS_WRITE: &str = "workers-scripts.write";
    /// Read D1 databases and query metadata (`developer_platform`).
    pub const D1_READ: &str = "d1.read";
    /// Create, migrate, and write D1 databases (`developer_platform`).
    pub const D1_WRITE: &str = "d1.write";
    /// Read Cloudflare Artifacts repositories (`other`).
    pub const ARTIFACTS_READ: &str = "artifacts.read";
    /// Create and write Cloudflare Artifacts repositories (`other`).
    pub const ARTIFACTS_WRITE: &str = "artifacts.write";

    /// Minimal required scopes for single-login Cloudflare account discovery and Worker deploys.
    pub const REQUIRED: &[&str] = &[ACCOUNT_SETTINGS_READ, WORKERS_ADMIN];
    /// Optional scopes users may decline during consent without blocking core Worker deployment.
    pub const OPTIONAL: &[&str] = &[D1_READ, D1_WRITE, ARTIFACTS_READ, ARTIFACTS_WRITE];

    /// Space-separated default scope string combining [`REQUIRED`] and [`OPTIONAL`].
    pub const DEFAULT_SCOPE: &str = "account-settings.read workers-scripts.admin d1.read d1.write artifacts.read artifacts.write";
}

/// Verified Hugging Face OAuth 2.0 scope IDs for Space creation, uploads, and gated model checks.
pub mod huggingface_scopes {
    /// OpenID Connect identity claim scope.
    pub const OPENID: &str = "openid";
    /// Read basic user profile fields (`username`, `fullname`, avatar).
    pub const PROFILE: &str = "profile";
    /// Read user and organization repositories.
    pub const READ_REPOS: &str = "read-repos";
    /// Create and push commits to repositories and Spaces.
    pub const WRITE_REPOS: &str = "write-repos";
    /// Manage repository settings including Space hardware and visibility.
    pub const MANAGE_REPOS: &str = "manage-repos";
    /// Read public gated repositories the authenticated user has been granted access to.
    pub const GATED_REPOS: &str = "gated-repos";

    /// Default scopes required for Hugging Face ZeroGPU Space onboarding.
    pub const REQUIRED: &[&str] =
        &[OPENID, PROFILE, READ_REPOS, WRITE_REPOS, MANAGE_REPOS, GATED_REPOS];

    /// Space-separated default scope string combining all [`REQUIRED`] Hugging Face scopes.
    pub const DEFAULT_SCOPE: &str =
        "openid profile read-repos write-repos manage-repos gated-repos";
}

/// Joins required and optional scope lists into a single deduplicated, space-separated string.
/// Trims whitespace, skips empty tokens, and splits any pre-joined space-delimited inputs safely.
pub fn join_scopes(required: &[&str], optional: &[&str]) -> String {
    let mut seen: Vec<&str> = Vec::new();
    for entry in required.iter().chain(optional.iter()) {
        for token in entry.split_whitespace() {
            if !seen.contains(&token) {
                seen.push(token);
            }
        }
    }
    seen.join(" ")
}

impl Provider {
    /// Cloudflare's OAuth endpoints using the verified minimal scope set from
    /// [`cloudflare_scopes::DEFAULT_SCOPE`] (`GET /client/v4/oauth/scopes`, verified `2026-12-29`).
    ///
    /// Required scopes (`account-settings.read`, `workers-scripts.admin`) support account lookup
    /// and Worker deployment. Optional scopes (`d1.read`, `d1.write`, `artifacts.read`,
    /// `artifacts.write`) are configured as `optional_scopes` on the registered public PKCE
    /// client so buyers may decline them during consent. The app supplies its own public client id.
    pub fn cloudflare(client_id: impl Into<String>) -> Self {
        Self {
            name: String::from("Cloudflare"),
            authorize_url: String::from("https://dash.cloudflare.com/oauth2/auth"),
            token_url: String::from("https://dash.cloudflare.com/oauth2/token"),
            revoke_url: Some(String::from("https://dash.cloudflare.com/oauth2/revoke")),
            client_id: client_id.into(),
            scope: String::from(cloudflare_scopes::DEFAULT_SCOPE),
            denied_codes: vec![String::from("access_denied")],
            // 3599 seconds is the lifetime Cloudflare's own token answers carry.
            default_expires_in: 3599,
        }
    }

    /// Cloudflare's OAuth endpoints with custom required and optional scope slices, formatted via
    /// [`join_scopes`].
    pub fn cloudflare_with_scopes(
        client_id: impl Into<String>,
        required: &[&str],
        optional: &[&str],
    ) -> Self {
        let mut provider = Self::cloudflare(client_id);
        provider.scope = join_scopes(required, optional);
        provider
    }

    /// Cloudflare's OAuth endpoints with [`cloudflare_scopes::REQUIRED`] plus optional D1 and/or
    /// Artifacts scopes based on app needs.
    pub fn cloudflare_minimal(
        client_id: impl Into<String>,
        include_d1: bool,
        include_artifacts: bool,
    ) -> Self {
        let mut optional = Vec::new();
        if include_d1 {
            optional.push(cloudflare_scopes::D1_READ);
            optional.push(cloudflare_scopes::D1_WRITE);
        }
        if include_artifacts {
            optional.push(cloudflare_scopes::ARTIFACTS_READ);
            optional.push(cloudflare_scopes::ARTIFACTS_WRITE);
        }
        Self::cloudflare_with_scopes(client_id, cloudflare_scopes::REQUIRED, &optional)
    }

    /// Hugging Face's OAuth 2.0 / OIDC endpoints using [`huggingface_scopes::DEFAULT_SCOPE`].
    ///
    /// Uses public PKCE S256 with no client secret. The app supplies its own public client id.
    pub fn huggingface(client_id: impl Into<String>) -> Self {
        Self {
            name: String::from("Hugging Face"),
            authorize_url: String::from("https://huggingface.co/oauth/authorize"),
            token_url: String::from("https://huggingface.co/oauth/token"),
            revoke_url: Some(String::from("https://huggingface.co/oauth/revoke")),
            client_id: client_id.into(),
            scope: String::from(huggingface_scopes::DEFAULT_SCOPE),
            denied_codes: vec![String::from("access_denied")],
            default_expires_in: 3600,
        }
    }

    /// Hugging Face's OAuth endpoints with custom required and optional scope slices, formatted via
    /// [`join_scopes`].
    pub fn huggingface_with_scopes(
        client_id: impl Into<String>,
        required: &[&str],
        optional: &[&str],
    ) -> Self {
        let mut provider = Self::huggingface(client_id);
        provider.scope = join_scopes(required, optional);
        provider
    }
}

/// Why a sign-in stopped. The page turns `kind` into plain words. `detail` never holds a code or a token.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum ConnectError {
    /// The person clicked Deny on the provider's consent page.
    Denied,
    /// The provider answered with some other error, in its own words.
    Refused(String),
    /// Nothing came back from the browser within the wait.
    TimedOut,
    /// A newer sign-in, or a disconnect, ended this one.
    Cancelled,
    /// The provider could not be reached, or sent an answer the app cannot read.
    Network(String),
    /// The app could not listen on 127.0.0.1, make random bytes or read its own sign-in address.
    Local(String),
}

/// An access token. Debug prints no part of it, nor of the refresh token it may carry.
pub struct Token {
    secret: String,
    refresh_secret: Option<String>,
    expires_at: Instant,
    granted_scopes: Vec<String>,
}

impl Token {
    /// A token that lapses a minute before `expires_in` seconds from now, so no call starts on a token about to lapse.
    pub fn new(secret: String, expires_in: u64) -> Self {
        Self::with_refresh(secret, None, expires_in)
    }

    /// A token with the refresh token the provider sent beside it, when it sent one. Caps lifetimes
    /// so untrusted `expires_in` values from a provider answer cannot overflow `Instant`.
    pub fn with_refresh(secret: String, refresh_secret: Option<String>, expires_in: u64) -> Self {
        Self::with_refresh_and_scopes(secret, refresh_secret, expires_in, Vec::new())
    }

    /// A token with optional refresh token and the scope tokens actually granted by the provider.
    /// Caps lifetimes so untrusted `expires_in` values from a provider answer cannot overflow `Instant`.
    pub fn with_refresh_and_scopes(
        secret: String,
        refresh_secret: Option<String>,
        expires_in: u64,
        granted_scopes: Vec<String>,
    ) -> Self {
        const MAX_LIFETIME_SECS: u64 = 10 * 365 * 24 * 60 * 60;
        let now = Instant::now();
        let lifetime = Duration::from_secs(expires_in.saturating_sub(60).min(MAX_LIFETIME_SECS));
        let expires_at = now.checked_add(lifetime).unwrap_or(now);
        Self { secret, refresh_secret, expires_at, granted_scopes }
    }

    /// The token for an Authorization header, or None once it has lapsed.
    pub fn bearer(&self) -> Option<&str> {
        (Instant::now() < self.expires_at).then_some(self.secret.as_str())
    }

    /// The refresh token, when the provider sent one. Debug prints no part of it.
    pub fn refresh_token(&self) -> Option<&str> {
        self.refresh_secret.as_deref()
    }

    /// Scope tokens granted by the provider in the token response, if returned.
    pub fn granted_scopes(&self) -> &[String] {
        &self.granted_scopes
    }

    /// Whether the provider explicitly granted `scope` in the token response.
    pub fn has_scope(&self, scope: &str) -> bool {
        self.granted_scopes.iter().any(|granted| granted == scope)
    }

    /// Whole seconds remaining until this token is considered expired for new native requests.
    pub fn remaining_secs(&self) -> u64 {
        self.expires_at.saturating_duration_since(Instant::now()).as_secs()
    }

    /// Restores a previously persisted token from its remaining valid seconds without subtracting another buffer.
    pub fn from_remaining(
        secret: String,
        refresh_secret: Option<String>,
        remaining_secs: u64,
    ) -> Self {
        const MAX_LIFETIME_SECS: u64 = 10 * 365 * 24 * 60 * 60;
        let now = Instant::now();
        let lifetime = Duration::from_secs(remaining_secs.min(MAX_LIFETIME_SECS));
        let expires_at = now.checked_add(lifetime).unwrap_or(now);
        Self { secret, refresh_secret, expires_at, granted_scopes: Vec::new() }
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(hidden)")
    }
}

/// 32 random bytes as base64url: 43 characters, for a PKCE verifier (RFC 7636 asks 43 to 128) or a state value.
pub(crate) fn random() -> Result<String, ConnectError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| ConnectError::Local(e.to_string()))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The S256 code challenge for a verifier (RFC 7636, section 4.2).
pub(crate) fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()).as_slice())
}

/// A PKCE (S256) authorization URL for the provider's consent page.
pub(crate) fn build_authorize_url(
    provider: &Provider,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, ConnectError> {
    let invalid = |e: url::ParseError| ConnectError::Local(e.to_string());
    let mut url = url::Url::parse(&provider.authorize_url).map_err(invalid)?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &provider.client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", &provider.scope)
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.to_string())
}

/// What the listener does with one browser request.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Step {
    /// Not the callback, such as /favicon.ico: answer 404 and keep waiting.
    NotFound,
    /// A callback for another sign-in, such as an older tab: say so and keep waiting.
    OutOfDate,
    /// The sign-in is over: a code, or why not.
    Done(Result<String, ConnectError>),
}

/// Compares two strings in time that depends only on their lengths, so a page cannot learn the state byte by byte.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Reads one request target, such as `/callback?code=…&state=…`. The state is checked first, so a page that only
/// guesses the port can neither finish nor end a sign-in.
pub(crate) fn parse_step(
    target: &str,
    state: &str,
    provider: &str,
    denied_codes: &[String],
) -> Step {
    let query = match target.strip_prefix("/callback") {
        Some("") => "",
        Some(rest) => match rest.strip_prefix('?') {
            Some(query) => query,
            None => return Step::NotFound,
        },
        None => return Step::NotFound,
    };
    let (mut code, mut error, mut description, mut got_state) = (None, None, None, None);
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        let slot = match key.as_ref() {
            "code" => &mut code,
            "error" => &mut error,
            "error_description" => &mut description,
            "state" => &mut got_state,
            _ => continue,
        };
        *slot = Some(value.into_owned());
    }
    if !got_state.as_deref().is_some_and(|got| same(got, state)) {
        return Step::OutOfDate;
    }
    Step::Done(match (code, error) {
        (_, Some(error)) if denied_codes.contains(&error) => Err(ConnectError::Denied),
        (_, Some(error)) => Err(ConnectError::Refused(description.unwrap_or(error))),
        (Some(code), None) if !code.is_empty() => Ok(code),
        _ => Err(ConnectError::Refused(format!("{provider} sent no code"))),
    })
}

/// What the listener needs to read a callback and answer the browser.
struct Callback {
    state: String,
    provider: String,
    denied_codes: Vec<String>,
    app_name: String,
}

/// The first line of an HTTP request, such as `GET /callback?code=… HTTP/1.1`, kept as soon as it arrives. The rest
/// of the headers is drained up to 64 KiB within `READ`, because closing a socket with unread bytes resets it and the
/// browser would show an error instead of the page. A request too long to drain, or one that stalls, still counts.
async fn request_line(stream: &mut TcpStream) -> Option<String> {
    let deadline = tokio::time::Instant::now() + READ;
    let (mut request, mut chunk): (Vec<u8>, _) = (Vec::new(), [0u8; 4096]);
    let mut line = None;
    loop {
        if line.is_none()
            && let Some(end) = request.windows(2).position(|w| w == b"\r\n")
        {
            line = Some(String::from_utf8(request[..end].to_vec()).ok()?);
        }
        if request.windows(4).any(|w| w == b"\r\n\r\n") || request.len() > 65536 {
            return line;
        }
        match tokio::time::timeout_at(deadline, stream.read(&mut chunk)).await {
            Ok(Ok(read)) if read > 0 => request.extend_from_slice(&chunk[..read]),
            _ => return line,
        }
    }
}

/// Escapes the few characters that could change the callback page's markup.
fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Answers one browser connection with a short page and safety headers. Returns the sign-in's end, or None to keep
/// waiting.
async fn serve(mut stream: TcpStream, cb: &Callback) -> Option<Result<String, ConnectError>> {
    let line = request_line(&mut stream).await?;
    let mut parts = line.split(' ');
    let step = match (parts.next(), parts.next()) {
        (Some("GET"), Some(target)) => {
            parse_step(target, &cb.state, &cb.provider, &cb.denied_codes)
        }
        _ => Step::NotFound,
    };
    let (provider, app) = (cb.provider.as_str(), cb.app_name.as_str());
    let status = match &step {
        Step::NotFound => "404 Not Found",
        Step::OutOfDate => "400 Bad Request",
        Step::Done(_) => "200 OK",
    };
    let words = match &step {
        Step::NotFound => String::from("Not found."),
        Step::OutOfDate => format!("This {provider} sign-in is out of date. Close this tab."),
        Step::Done(Ok(_)) => format!("{provider} answered. Go back to {app} to finish."),
        Step::Done(Err(ConnectError::Denied)) => format!("You did not allow {app}."),
        Step::Done(Err(_)) => format!("{provider} did not connect {app}. Go back to the app."),
    };
    let (title, text) = (escape(app), escape(&words));
    let body = format!("<!doctype html><meta charset=utf-8><title>{title}</title><p>{text}</p>");
    let size = body.len();
    let response = format!("HTTP/1.1 {status}\r\n{HEADERS}Content-Length: {size}\r\n\r\n{body}");
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    match step {
        Step::Done(done) => Some(done),
        _ => None,
    }
}

/// Serves the listener until a callback ends the sign-in, `wait` runs out or `cancel` fires. Each connection gets its
/// own task, so a browser's idle preconnect cannot hold up the real request. Accept errors that keep coming, such as
/// running out of file handles, end the sign-in in words instead of spinning until the timeout.
async fn wait_for_code(
    listener: TcpListener,
    cb: Callback,
    wait: Duration,
    mut cancel: oneshot::Receiver<()>,
) -> Result<String, ConnectError> {
    let cb = Arc::new(cb);
    let (done_tx, mut done_rx) = mpsc::channel(1);
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    let mut failures = 0;
    let deadline = tokio::time::sleep(wait);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let stream = match accepted {
                    Ok((stream, _)) => stream,
                    Err(e) => {
                        failures += 1;
                        if failures >= ACCEPT_FAILURES {
                            let words = format!("the sign-in listener failed: {e}");
                            return Err(ConnectError::Local(words));
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    }
                };
                failures = 0;
                // Past the cap, the stream drops here and the connection closes.
                let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
                let (done_tx, cb) = (done_tx.clone(), cb.clone());
                tokio::spawn(async move {
                    let _slot = slot;
                    if let Some(done) = serve(stream, &cb).await {
                        let _ = done_tx.send(done).await;
                    }
                });
            }
            Some(done) = done_rx.recv() => return done,
            () = &mut deadline => return Err(ConnectError::TimedOut),
            _ = &mut cancel => return Err(ConnectError::Cancelled),
        }
    }
}

#[derive(serde::Deserialize)]
struct TokenAnswer {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    scope: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

/// The words for a token answer the app cannot parse.
fn unreadable(provider: &str, status: u16) -> ConnectError {
    ConnectError::Network(format!("{provider} sent an answer the app cannot read (HTTP {status})"))
}

/// Trades a code for a token at the provider's token endpoint (RFC 6749, section 4.1.3, with RFC 7636's verifier
/// and no client secret).
async fn exchange_code(
    http: &reqwest::Client,
    provider: &Provider,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<Token, ConnectError> {
    let network = |e: reqwest::Error| ConnectError::Network(e.without_url().to_string());
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", provider.client_id.as_str()),
        ("code_verifier", verifier),
    ];
    let url = provider.token_url.as_str();
    let response = http.post(url).form(&form).send().await.map_err(network)?;
    let status = response.status().as_u16();
    let text = response.text().await.map_err(network)?;
    read_token_answer(provider, status, &text, None)
}

/// Reads a token endpoint's answer into a token, with the error words the code exchange and the refresh share.
/// `keep_refresh` is the refresh token the call was made with: it stays in force when the answer sends no new one.
fn read_token_answer(
    provider: &Provider,
    status: u16,
    text: &str,
    keep_refresh: Option<String>,
) -> Result<Token, ConnectError> {
    let name = provider.name.as_str();
    let answer: TokenAnswer = serde_json::from_str(text).map_err(|_| unreadable(name, status))?;
    let words = answer.error_description.or(answer.error);
    let ok = (200..300).contains(&status);
    match answer.access_token {
        Some(secret) if ok && !secret.is_empty() => {
            let refresh = answer.refresh_token.filter(|t| !t.is_empty()).or(keep_refresh);
            let expires_in = answer.expires_in.unwrap_or(provider.default_expires_in);
            let granted_scopes = answer
                .scope
                .as_deref()
                .map(|raw| raw.split_whitespace().map(str::to_owned).collect())
                .unwrap_or_default();
            Ok(Token::with_refresh_and_scopes(secret, refresh, expires_in, granted_scopes))
        }
        _ => match words {
            Some(words) => Err(ConnectError::Refused(words)),
            None if ok => Err(unreadable(name, status)),
            None => Err(ConnectError::Refused(format!("HTTP {status}"))),
        },
    }
}

/// Trades a refresh token for a new access token (RFC 6749, section 6). When the answer carries no new refresh
/// token the one it was called with stays in force, so the token it returns keeps it.
pub async fn refresh(
    http: &reqwest::Client,
    provider: &Provider,
    refresh_token: &str,
) -> Result<Token, ConnectError> {
    let network = |e: reqwest::Error| ConnectError::Network(e.without_url().to_string());
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", provider.client_id.as_str()),
    ];
    let url = provider.token_url.as_str();
    let response = http.post(url).form(&form).send().await.map_err(network)?;
    let status = response.status().as_u16();
    let text = response.text().await.map_err(network)?;
    read_token_answer(provider, status, &text, Some(refresh_token.to_owned()))
}

/// Asks the provider to revoke a token (RFC 7009, section 2.1). A provider with no revocation endpoint is a no-op.
/// No error string carries any part of the token.
pub async fn revoke(
    http: &reqwest::Client,
    provider: &Provider,
    token: &str,
) -> Result<(), ConnectError> {
    let Some(url) = provider.revoke_url.as_deref() else { return Ok(()) };
    let network = |e: reqwest::Error| ConnectError::Network(e.without_url().to_string());
    let form = [("token", token), ("client_id", provider.client_id.as_str())];
    let response = http.post(url).form(&form).send().await.map_err(network)?;
    let status = response.status().as_u16();
    if (200..300).contains(&status) {
        Ok(())
    } else {
        Err(ConnectError::Refused(format!("HTTP {status}")))
    }
}

/// The one sign-in an app runs at a time. Beginning a new sign-in, or cancelling, fires the receiver of the one
/// before it, so a newer sign-in or a disconnect ends the older wait. The generation counter tells a caller whether
/// the sign-in it began is still the current one.
pub struct SignInSlot {
    generation: AtomicU64,
    pending: Mutex<Option<oneshot::Sender<()>>>,
}

impl Default for SignInSlot {
    fn default() -> Self {
        Self::new()
    }
}

impl SignInSlot {
    /// A slot with no sign-in waiting.
    pub fn new() -> Self {
        Self { generation: AtomicU64::new(0), pending: Mutex::new(None) }
    }

    fn advance(&self, next: Option<oneshot::Sender<()>>) -> u64 {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let generation = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        if let Some(previous) = std::mem::replace(&mut *pending, next) {
            let _ = previous.send(());
        }
        generation
    }

    /// Starts a new generation and returns its number with the receiver that fires when it ends.
    /// A previous generation's sender fires here, ending its wait. A poisoned lock is recovered:
    /// the sign-in state inside is still sound.
    pub fn begin(&self) -> (u64, oneshot::Receiver<()>) {
        let (tx, rx) = oneshot::channel();
        (self.advance(Some(tx)), rx)
    }

    /// Ends the current generation without beginning a new one: its sender fires and its number is
    /// no longer current. Returns the generation a next `begin` will supersede.
    pub fn cancel(&self) -> u64 {
        self.advance(None)
    }

    /// Whether `generation` is still the sign-in the app is waiting on.
    pub fn is_current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::Acquire) == generation
    }
}

/// One sign-in in progress: the listener is up and the consent page is ready to open.
pub struct Flow {
    listener: TcpListener,
    redirect_uri: String,
    state: String,
    verifier: String,
    provider: Provider,
    app_name: String,
    /// The provider's consent page, for the browser.
    pub url: String,
}

impl Flow {
    /// Listens on a free port on 127.0.0.1 and makes a fresh verifier and state. `app_name` is how the callback page
    /// names the app.
    pub async fn begin(
        provider: Provider,
        app_name: impl Into<String>,
    ) -> Result<Self, ConnectError> {
        let local = |e: std::io::Error| ConnectError::Local(e.to_string());
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(local)?;
        let port = listener.local_addr().map_err(local)?.port();
        let redirect_uri = format!("http://127.0.0.1:{port}/callback");
        let (verifier, state) = (random()?, random()?);
        let url = build_authorize_url(&provider, &redirect_uri, &state, &challenge(&verifier))?;
        let app_name = app_name.into();
        Ok(Self { listener, redirect_uri, state, verifier, provider, app_name, url })
    }

    /// Waits for the browser, then trades the code for a token. The listener closes when this returns.
    pub async fn finish(
        self,
        http: &reqwest::Client,
        wait: Duration,
        cancel: oneshot::Receiver<()>,
    ) -> Result<Token, ConnectError> {
        let cb = Callback {
            state: self.state,
            provider: self.provider.name.clone(),
            denied_codes: self.provider.denied_codes.clone(),
            app_name: self.app_name,
        };
        let code = wait_for_code(self.listener, cb, wait, cancel).await?;
        exchange_code(http, &self.provider, &code, &self.redirect_uri, &self.verifier).await
    }
}

/// Standalone loopback listener on `127.0.0.1` for sign-in flows where the caller opens the consent page and
/// exchanges the authorization code itself, reusing [`Flow`]'s hardened HTTP callback server.
pub struct Loopback {
    listener: TcpListener,
    /// The `http://127.0.0.1:<port>/callback` redirect URI bound for this sign-in attempt.
    pub redirect_uri: String,
    state: String,
    provider: String,
    denied_codes: Vec<String>,
    app_name: String,
}

impl Loopback {
    /// Binds `127.0.0.1:0` and validates `expected_state` (1..=256 ASCII graphic bytes).
    pub async fn bind(
        expected_state: impl Into<String>,
        provider_name: impl Into<String>,
        app_name: impl Into<String>,
    ) -> Result<Self, ConnectError> {
        let state = expected_state.into();
        if state.is_empty() || state.len() > 256 || !state.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(ConnectError::Local(String::from("Invalid OAuth state")));
        }
        let local = |e: std::io::Error| ConnectError::Local(e.to_string());
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(local)?;
        let port = listener.local_addr().map_err(local)?.port();
        let redirect_uri = format!("http://127.0.0.1:{port}/callback");
        Ok(Self {
            listener,
            redirect_uri,
            state,
            provider: provider_name.into(),
            denied_codes: vec![String::from("access_denied")],
            app_name: app_name.into(),
        })
    }

    /// Waits for a browser callback with matching `state`, returning the authorization `code`.
    pub async fn wait_for_code(
        self,
        wait: Duration,
        cancel: oneshot::Receiver<()>,
    ) -> Result<String, ConnectError> {
        let cb = Callback {
            state: self.state,
            provider: self.provider,
            denied_codes: self.denied_codes,
            app_name: self.app_name,
        };
        wait_for_code(self.listener, cb, wait, cancel).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::{collections::HashMap, future::Future};

    const CLIENT: &str = "fictional-client-id";
    const APP: &str = "Example App";
    const REDIRECT: &str = "http://127.0.0.1:4321/callback";
    const CODE: &str = "fictional-code";
    const VERIFIER: &str = "fictional-verifier";
    const CALLBACK: &str = "GET /callback?code=c&state=s HTTP/1.1\r\n";
    const JSON: &str = "Content-Type: application/json\r\nConnection: close\r\n";

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    fn provider() -> Provider {
        Provider::cloudflare(CLIENT)
    }

    /// The Cloudflare provider with its token endpoint moved to a local mock.
    fn at(token_url: String) -> Provider {
        Provider { token_url, ..provider() }
    }

    fn step(target: &str, state: &str) -> Step {
        parse_step(target, state, "Cloudflare", &[String::from("access_denied")])
    }

    fn callback(state: &str) -> Callback {
        Callback {
            state: state.into(),
            provider: String::from("Cloudflare"),
            denied_codes: vec![String::from("access_denied")],
            app_name: String::from(APP),
        }
    }

    /// A listener on a free port, as a sign-in makes one.
    async fn listener() -> (TcpListener, u16) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        (listener, port)
    }

    /// A browser visiting one address on the listener. Returns the whole response.
    async fn page(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
        let request = format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }

    /// A browser visiting one address on the listener. Returns the status line.
    async fn visit(port: u16, target: &str) -> String {
        page(port, target).await.lines().next().unwrap_or_default().to_owned()
    }

    /// The Content-Length a request head declares, or 0.
    fn content_length(head: &str) -> usize {
        for line in head.lines() {
            let line = line.to_ascii_lowercase();
            if let Some(value) = line.strip_prefix("content-length:") {
                return value.trim().parse().unwrap();
            }
        }
        0
    }

    /// A token endpoint that answers one request with `status` and `body`, and hands back the form it got.
    async fn token_endpoint(
        status: &'static str,
        body: &'static str,
    ) -> (String, tokio::task::JoinHandle<HashMap<String, String>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let url = format!("http://{}/oauth2/token", listener.local_addr().unwrap());
        let served = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let (mut request, mut chunk): (Vec<u8>, _) = (Vec::new(), [0u8; 4096]);
            let form = loop {
                let read = stream.read(&mut chunk).await.unwrap();
                request.extend_from_slice(&chunk[..read]);
                let text = String::from_utf8_lossy(&request).into_owned();
                if let Some((head, form)) = text.split_once("\r\n\r\n")
                    && form.len() >= content_length(head)
                {
                    break form.to_owned();
                }
                assert!(read > 0, "the request ended early");
            };
            let size = body.len();
            let reply = format!("HTTP/1.1 {status}\r\n{JSON}Content-Length: {size}\r\n\r\n{body}");
            stream.write_all(reply.as_bytes()).await.unwrap();
            url::form_urlencoded::parse(form.as_bytes()).into_owned().collect()
        });
        (url, served)
    }

    /// An address where nothing listens.
    async fn closed_url() -> String {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        format!("http://{}/oauth2/token", listener.local_addr().unwrap())
    }

    #[test]
    fn the_challenge_matches_rfc_7636_appendix_b() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn each_verifier_and_state_is_new_and_url_safe() {
        let (a, b) = (random().unwrap(), random().unwrap());
        assert_ne!(a, b);
        for value in [a, b] {
            assert_eq!(value.len(), 43);
            assert!(value.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
        }
    }

    #[test]
    fn the_consent_page_asks_for_verified_cloudflare_scopes_with_s256_and_a_loopback_redirect() {
        let built = build_authorize_url(&provider(), REDIRECT, "s", "c").unwrap();
        let url = url::Url::parse(&built).unwrap();
        assert_eq!(
            url.origin().ascii_serialization() + url.path(),
            "https://dash.cloudflare.com/oauth2/auth"
        );
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let expect = [
            ("response_type", "code"),
            ("client_id", CLIENT),
            ("redirect_uri", REDIRECT),
            ("scope", cloudflare_scopes::DEFAULT_SCOPE),
            ("state", "s"),
            ("code_challenge", "c"),
            ("code_challenge_method", "S256"),
        ];
        assert_eq!(query.len(), expect.len());
        for (key, value) in expect {
            assert_eq!(query[key], value, "{key}");
        }
    }

    #[test]
    fn cloudflare_minimal_and_custom_scopes_deduplicate_and_preserve_order() {
        assert_eq!(
            Provider::cloudflare_minimal(CLIENT, false, false).scope,
            "account-settings.read workers-scripts.admin"
        );
        assert_eq!(
            Provider::cloudflare_minimal(CLIENT, true, false).scope,
            "account-settings.read workers-scripts.admin d1.read d1.write"
        );
        assert_eq!(
            Provider::cloudflare_minimal(CLIENT, false, true).scope,
            "account-settings.read workers-scripts.admin artifacts.read artifacts.write"
        );
        assert_eq!(
            Provider::cloudflare_minimal(CLIENT, true, true).scope,
            cloudflare_scopes::DEFAULT_SCOPE
        );
        let custom = Provider::cloudflare_with_scopes(
            CLIENT,
            &["  account-settings.read   workers-scripts.admin ", "", "account-settings.read"],
            &["d1.read", "  ", "workers-scripts.admin artifacts.read"],
        );
        assert_eq!(
            custom.scope,
            "account-settings.read workers-scripts.admin d1.read artifacts.read"
        );
    }

    #[test]
    fn token_answer_records_granted_scopes_without_exposing_secret() {
        let answer = r#"{"access_token":"fictional-token","expires_in":3599,"scope":"account-settings.read workers-scripts.admin d1.read"}"#;
        let token = read_token_answer(&provider(), 200, answer, None).unwrap();
        assert_eq!(format!("{token:?}"), "Token(hidden)");
        assert_eq!(
            token.granted_scopes(),
            &[
                String::from("account-settings.read"),
                String::from("workers-scripts.admin"),
                String::from("d1.read"),
            ]
        );
        assert!(token.has_scope(cloudflare_scopes::ACCOUNT_SETTINGS_READ));
        assert!(token.has_scope(cloudflare_scopes::WORKERS_ADMIN));
        assert!(token.has_scope(cloudflare_scopes::D1_READ));
        assert!(!token.has_scope(cloudflare_scopes::D1_WRITE));
        assert!(!token.has_scope(cloudflare_scopes::ARTIFACTS_WRITE));

        let omitted = r#"{"access_token":"fictional-token","expires_in":3599}"#;
        let token_no_scope = read_token_answer(&provider(), 200, omitted, None).unwrap();
        assert!(token_no_scope.granted_scopes().is_empty());
        assert!(!token_no_scope.has_scope(cloudflare_scopes::WORKERS_ADMIN));
    }

    #[test]
    fn an_invalid_consent_address_is_a_local_error_not_a_panic() {
        let bad = Provider { authorize_url: String::from("not a url"), ..provider() };
        let out = build_authorize_url(&bad, REDIRECT, "s", "c");
        assert!(matches!(out, Err(ConnectError::Local(_))));
    }

    #[test]
    fn the_state_comparison_needs_the_same_bytes_and_length() {
        assert!(same("state", "state"));
        assert!(same("", ""));
        assert!(!same("state", "stage"));
        assert!(!same("state", "states"));
        assert!(!same("", "s"));
    }

    #[test]
    fn the_listener_reads_each_callback_by_its_state_first() {
        assert_eq!(step("/favicon.ico", "s"), Step::NotFound);
        assert_eq!(step("/callbacks?code=c&state=s", "s"), Step::NotFound);
        assert_eq!(step("/callback?code=c&state=other", "s"), Step::OutOfDate);
        assert_eq!(step("/callback?code=c&state=t", "s"), Step::OutOfDate);
        assert_eq!(step("/callback?code=c&state=ss", "s"), Step::OutOfDate);
        assert_eq!(step("/callback?error=access_denied", "s"), Step::OutOfDate);
        assert_eq!(step("/callback?code=c&state=s", "s"), Step::Done(Ok("c".into())));
        assert_eq!(
            step("/callback?error=access_denied&state=s", "s"),
            Step::Done(Err(ConnectError::Denied))
        );
        assert_eq!(
            step("/callback?error=server_error&error_description=Try+again+later&state=s", "s"),
            Step::Done(Err(ConnectError::Refused("Try again later".into())))
        );
        assert_eq!(
            step("/callback?state=s", "s"),
            Step::Done(Err(ConnectError::Refused("Cloudflare sent no code".into())))
        );
    }

    #[test]
    fn the_listener_waits_through_stray_requests_until_its_own_callback() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            let browser = async {
                assert_eq!(visit(port, "/favicon.ico").await, "HTTP/1.1 404 Not Found");
                let older = visit(port, "/callback?code=old&state=older-tab").await;
                assert_eq!(older, "HTTP/1.1 400 Bad Request");
                let own = visit(port, "/callback?code=fictional-code&state=s").await;
                assert_eq!(own, "HTTP/1.1 200 OK");
            };
            let wait = wait_for_code(listener, callback("s"), WAIT, cancel);
            let (code, ()) = tokio::join!(wait, browser);
            assert_eq!(code, Ok(String::from("fictional-code")));
        });
    }

    #[test]
    fn the_callback_page_names_the_app_and_the_provider() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            let wait = wait_for_code(listener, callback("s"), WAIT, cancel);
            let (code, response) = tokio::join!(wait, page(port, "/callback?code=c&state=s"));
            assert_eq!(code, Ok(String::from("c")));
            assert!(response.contains("<title>Example App</title>"), "{response}");
            assert!(response.contains("Cloudflare answered."), "{response}");
            assert!(response.contains("Go back to Example App"), "{response}");
        });
    }

    #[test]
    fn a_long_browser_request_still_gets_its_page() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            let browser = async {
                let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
                let filler = "x".repeat(6000);
                let request = format!("{CALLBACK}Host: 127.0.0.1\r\nX-Filler: {filler}\r\n\r\n");
                stream.write_all(request.as_bytes()).await.unwrap();
                let mut response = String::new();
                stream.read_to_string(&mut response).await.unwrap();
                assert!(response.starts_with("HTTP/1.1 200 OK"), "{response}");
                for header in [
                    "Content-Security-Policy: default-src 'none'",
                    "X-Content-Type-Options: nosniff",
                    "Referrer-Policy: no-referrer",
                ] {
                    assert!(response.contains(header), "{header}");
                }
            };
            let wait = wait_for_code(listener, callback("s"), WAIT, cancel);
            let (code, ()) = tokio::join!(wait, browser);
            assert_eq!(code, Ok(String::from("c")));
        });
    }

    #[test]
    fn a_request_too_long_to_drain_still_delivers_its_callback() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            let browser = async {
                let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
                let cookies = "c".repeat(80_000);
                let request = format!("{CALLBACK}Cookie: {cookies}\r\n\r\n");
                // The listener stops reading at 64 KiB, so the end of this write or the reply may be cut off.
                let _ = stream.write_all(request.as_bytes()).await;
                let _ = stream.read_to_end(&mut Vec::new()).await;
            };
            let wait = wait_for_code(listener, callback("s"), WAIT, cancel);
            let (code, ()) = tokio::join!(wait, browser);
            assert_eq!(code, Ok(String::from("c")));
        });
    }

    #[test]
    fn a_denied_consent_ends_the_wait() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            let wait = wait_for_code(listener, callback("s"), WAIT, cancel);
            let browser = visit(port, "/callback?error=access_denied&state=s");
            let (code, status) = tokio::join!(wait, browser);
            assert_eq!(code, Err(ConnectError::Denied));
            assert_eq!(status, "HTTP/1.1 200 OK");
        });
    }

    #[test]
    fn a_silent_connection_does_not_hold_up_the_callback() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            // A browser's preconnect: a socket that never sends a request.
            let _idle = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
            let wait = wait_for_code(listener, callback("s"), Duration::from_secs(5), cancel);
            let (code, _) = tokio::join!(wait, visit(port, "/callback?code=c&state=s"));
            assert_eq!(code, Ok(String::from("c")));
        });
    }

    #[test]
    fn a_wait_nobody_answers_times_out_and_closes_the_port() {
        run(async {
            let (listener, port) = listener().await;
            let (_keep, cancel) = oneshot::channel();
            let wait = Duration::from_millis(50);
            let code = wait_for_code(listener, callback("s"), wait, cancel).await;
            assert_eq!(code, Err(ConnectError::TimedOut));
            let gone = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.is_err();
            assert!(gone, "the listener is gone");
        });
    }

    #[test]
    fn a_newer_connect_cancels_the_wait() {
        run(async {
            let (listener, _) = listener().await;
            let (stop, cancel) = oneshot::channel();
            stop.send(()).unwrap();
            let out = wait_for_code(listener, callback("s"), WAIT, cancel).await;
            assert_eq!(out, Err(ConnectError::Cancelled));
        });
    }

    #[test]
    fn the_code_and_verifier_buy_a_token() {
        run(async {
            let answer = r#"{"access_token":"fictional-token","expires_in":3599}"#;
            let (token_url, served) = token_endpoint("200 OK", answer).await;
            let http = reqwest::Client::new();
            let out = exchange_code(&http, &at(token_url), CODE, REDIRECT, VERIFIER).await;
            assert_eq!(out.unwrap().bearer(), Some("fictional-token"));
            let form = served.await.unwrap();
            let expect = [
                ("grant_type", "authorization_code"),
                ("code", CODE),
                ("redirect_uri", REDIRECT),
                ("client_id", CLIENT),
                ("code_verifier", VERIFIER),
            ];
            assert_eq!(form.len(), expect.len());
            for (key, value) in expect {
                assert_eq!(form[key], value, "{key}");
            }
        });
    }

    #[test]
    fn a_refused_code_comes_back_in_the_providers_words() {
        run(async {
            let answer = r#"{"error":"invalid_grant","error_description":"Code expired"}"#;
            let (token_url, _served) = token_endpoint("400 Bad Request", answer).await;
            let http = reqwest::Client::new();
            let out = exchange_code(&http, &at(token_url), "late", REDIRECT, "v").await;
            assert_eq!(out.unwrap_err(), ConnectError::Refused("Code expired".into()));
        });
    }

    #[test]
    fn a_token_answer_the_app_cannot_read_is_a_network_failure_not_a_refusal() {
        run(async {
            let http = reqwest::Client::new();
            let cases = [("502 Bad Gateway", "<html>error</html>", 502), ("200 OK", "{}", 200)];
            for (status, body, code) in cases {
                let (token_url, _served) = token_endpoint(status, body).await;
                let out = exchange_code(&http, &at(token_url), "c", REDIRECT, "v").await;
                let want = format!("Cloudflare sent an answer the app cannot read (HTTP {code})");
                assert_eq!(out.unwrap_err(), ConnectError::Network(want));
            }
        });
    }

    #[test]
    fn an_unreachable_token_endpoint_is_a_network_failure() {
        run(async {
            let http = reqwest::Client::new();
            let out = exchange_code(&http, &at(closed_url().await), "c", REDIRECT, "v").await;
            assert!(matches!(out.unwrap_err(), ConnectError::Network(_)));
        });
    }

    #[test]
    fn a_whole_sign_in_opens_a_fresh_listener_and_ends_with_a_token() {
        run(async {
            let answer = r#"{"access_token":"fictional-token","expires_in":3599}"#;
            let (token_url, served) = token_endpoint("200 OK", answer).await;
            let flow = Flow::begin(at(token_url), APP).await.unwrap();
            let url = url::Url::parse(&flow.url).unwrap();
            let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
            assert_eq!(query["redirect_uri"], flow.redirect_uri);
            assert_eq!(query["code_challenge"], challenge(&flow.verifier));
            let port = url::Url::parse(&flow.redirect_uri).unwrap().port().unwrap();
            let (redirect_uri, verifier) = (flow.redirect_uri.clone(), flow.verifier.clone());
            let target = format!("/callback?code=fictional-code&state={}", query["state"]);
            let http = reqwest::Client::new();
            let (_keep, cancel) = oneshot::channel();
            let (out, status) =
                tokio::join!(flow.finish(&http, WAIT, cancel), visit(port, &target));
            assert_eq!(status, "HTTP/1.1 200 OK");
            assert_eq!(out.unwrap().bearer(), Some("fictional-token"));
            let form = served.await.unwrap();
            assert_eq!(form["redirect_uri"], redirect_uri);
            assert_eq!(form["code_verifier"], verifier);
        });
    }

    #[test]
    fn a_token_hides_itself_and_lapses_a_minute_early() {
        let token = Token::new("fictional-token".into(), 3599);
        assert_eq!(format!("{token:?}"), "Token(hidden)");
        assert_eq!(token.bearer(), Some("fictional-token"));
        assert_eq!(Token::new("fictional-token".into(), 60).bearer(), None);
    }

    #[test]
    fn a_refresh_buys_a_new_token_and_rotates_the_refresh_token() {
        run(async {
            let answer =
                r#"{"access_token":"new-token","refresh_token":"new-refresh","expires_in":3599}"#;
            let (token_url, served) = token_endpoint("200 OK", answer).await;
            let http = reqwest::Client::new();
            let out = refresh(&http, &at(token_url), "old-refresh").await.unwrap();
            assert_eq!(out.bearer(), Some("new-token"));
            assert_eq!(out.refresh_token(), Some("new-refresh"));
            let form = served.await.unwrap();
            let expect = [
                ("grant_type", "refresh_token"),
                ("refresh_token", "old-refresh"),
                ("client_id", CLIENT),
            ];
            assert_eq!(form.len(), expect.len());
            for (key, value) in expect {
                assert_eq!(form[key], value, "{key}");
            }
        });
    }

    #[test]
    fn a_refresh_without_rotation_keeps_the_callers_refresh_token() {
        run(async {
            for answer in [
                r#"{"access_token":"new-token","expires_in":3599}"#,
                r#"{"access_token":"new-token","refresh_token":"","expires_in":3599}"#,
            ] {
                let (token_url, _served) = token_endpoint("200 OK", answer).await;
                let http = reqwest::Client::new();
                let out = refresh(&http, &at(token_url), "old-refresh").await.unwrap();
                assert_eq!(out.refresh_token(), Some("old-refresh"), "{answer}");
            }
        });
    }

    #[test]
    fn a_refused_refresh_comes_back_in_the_providers_words() {
        run(async {
            let answer = r#"{"error":"invalid_grant","error_description":"Refresh token revoked"}"#;
            let (token_url, _served) = token_endpoint("400 Bad Request", answer).await;
            let http = reqwest::Client::new();
            let out = refresh(&http, &at(token_url), "old-refresh").await;
            assert_eq!(out.unwrap_err(), ConnectError::Refused("Refresh token revoked".into()));
        });
    }

    #[test]
    fn a_refresh_answer_the_app_cannot_read_is_a_network_failure() {
        run(async {
            let (token_url, _served) = token_endpoint("200 OK", "{}").await;
            let http = reqwest::Client::new();
            let out = refresh(&http, &at(token_url), "old-refresh").await;
            let want = "Cloudflare sent an answer the app cannot read (HTTP 200)";
            assert_eq!(out.unwrap_err(), ConnectError::Network(want.into()));
        });
    }

    #[test]
    fn an_unreachable_refresh_endpoint_is_a_network_failure() {
        run(async {
            let http = reqwest::Client::new();
            let out = refresh(&http, &at(closed_url().await), "old-refresh").await;
            assert!(matches!(out.unwrap_err(), ConnectError::Network(_)));
        });
    }

    #[test]
    fn a_revoke_posts_the_token_and_the_client_id() {
        run(async {
            let (url, served) = token_endpoint("200 OK", "").await;
            let provider = Provider { revoke_url: Some(url), ..provider() };
            let http = reqwest::Client::new();
            revoke(&http, &provider, "fictional-token").await.unwrap();
            let form = served.await.unwrap();
            let expect = [("token", "fictional-token"), ("client_id", CLIENT)];
            assert_eq!(form.len(), expect.len());
            for (key, value) in expect {
                assert_eq!(form[key], value, "{key}");
            }
        });
    }

    #[test]
    fn a_revoke_without_an_endpoint_is_a_no_op() {
        run(async {
            let provider = Provider { revoke_url: None, ..provider() };
            let http = reqwest::Client::new();
            assert_eq!(revoke(&http, &provider, "fictional-token").await, Ok(()));
        });
    }

    #[test]
    fn a_refused_revoke_is_an_error_that_never_names_the_token() {
        run(async {
            let (url, _served) = token_endpoint("400 Bad Request", "").await;
            let provider = Provider { revoke_url: Some(url), ..provider() };
            let http = reqwest::Client::new();
            let err = revoke(&http, &provider, "fictional-token").await.unwrap_err();
            assert_eq!(err, ConnectError::Refused("HTTP 400".into()));
            assert!(!format!("{err:?}").contains("fictional-token"));
        });
    }

    #[test]
    fn an_unreachable_revoke_endpoint_is_a_network_failure_that_never_names_the_token() {
        run(async {
            let provider = Provider { revoke_url: Some(closed_url().await), ..provider() };
            let http = reqwest::Client::new();
            let err = revoke(&http, &provider, "fictional-token").await.unwrap_err();
            assert!(matches!(err, ConnectError::Network(_)));
            assert!(!format!("{err:?}").contains("fictional-token"));
        });
    }

    #[test]
    fn a_newer_begin_cancels_the_wait_before_it() {
        let slot = SignInSlot::new();
        let (first, first_rx) = slot.begin();
        assert!(slot.is_current(first));
        let (second, _second_rx) = slot.begin();
        assert!(!slot.is_current(first));
        assert!(slot.is_current(second));
        run(async { assert_eq!(first_rx.await, Ok(())) });
    }

    #[test]
    fn a_cancel_ends_the_current_generation_without_a_new_one() {
        let slot = SignInSlot::default();
        let (generation, rx) = slot.begin();
        assert!(slot.is_current(generation));
        slot.cancel();
        assert!(!slot.is_current(generation));
        run(async { assert_eq!(rx.await, Ok(())) });
    }

    #[test]
    fn token_with_max_expires_in_does_not_panic_and_stays_valid() {
        let token = Token::with_refresh(String::from("tok"), Some(String::from("ref")), u64::MAX);
        assert_eq!(token.bearer(), Some("tok"));
        assert_eq!(token.refresh_token(), Some("ref"));
    }

    #[test]
    fn concurrent_slot_begin_and_cancel_leave_only_latest_uncancelled() {
        let slot = Arc::new(SignInSlot::new());
        let mut handles = Vec::new();
        for _ in 0..8 {
            let s = Arc::clone(&slot);
            handles.push(std::thread::spawn(move || {
                let mut pairs = Vec::new();
                for i in 0..50 {
                    if i % 3 == 0 {
                        s.cancel();
                    } else {
                        pairs.push(s.begin());
                    }
                }
                pairs
            }));
        }
        let all: Vec<(u64, oneshot::Receiver<()>)> =
            handles.into_iter().flat_map(|h| h.join().unwrap()).collect();
        let final_gen = slot.cancel();
        assert!(!slot.is_current(final_gen.saturating_sub(1)));
        run(async {
            for (g, rx) in all {
                assert!(g < final_gen);
                assert_eq!(rx.await, Ok(()));
            }
        });
    }

    #[test]
    fn token_remaining_secs_and_restore_round_trip() {
        let token = Token::with_refresh(String::from("tok"), Some(String::from("ref")), 600);
        let rem = token.remaining_secs();
        assert!((530..=540).contains(&rem));

        let restored = Token::from_remaining(String::from("tok"), Some(String::from("ref")), rem);
        assert_eq!(restored.bearer(), Some("tok"));
        assert_eq!(restored.refresh_token(), Some("ref"));
        assert!(restored.remaining_secs() <= rem);

        let expired = Token::from_remaining(String::from("tok"), None, 0);
        assert_eq!(expired.bearer(), None);
        assert_eq!(expired.remaining_secs(), 0);
    }

    #[test]
    fn errors_reach_the_page_as_a_kind_and_a_detail() {
        assert_eq!(serde_json::to_string(&ConnectError::Denied).unwrap(), r#"{"kind":"denied"}"#);
        assert_eq!(
            serde_json::to_string(&ConnectError::TimedOut).unwrap(),
            r#"{"kind":"timed-out"}"#
        );
        assert_eq!(
            serde_json::to_string(&ConnectError::Network("dns".into())).unwrap(),
            r#"{"kind":"network","detail":"dns"}"#
        );
    }

    #[test]
    fn loopback_rejects_invalid_state() {
        run(async {
            for bad in ["", "has space", &"a".repeat(257)] {
                let err = match Loopback::bind(bad, "Provider", "Example App").await {
                    Ok(_) => panic!("expected invalid state rejection for {bad:?}"),
                    Err(e) => e,
                };
                assert_eq!(err, ConnectError::Local(String::from("Invalid OAuth state")));
            }
        });
    }

    #[test]
    fn loopback_ignores_preconnect_favicon_and_mismatch_before_returning_code() {
        run(async {
            let lb = Loopback::bind("state-ok", "Workspace", "Example App").await.unwrap();
            let port = url::Url::parse(&lb.redirect_uri).unwrap().port().unwrap();
            let (_tx, rx) = oneshot::channel();
            let cli = tokio::spawn(async move {
                drop(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap());
                assert!(visit(port, "/favicon.ico").await.starts_with("HTTP/1.1 404"));
                assert!(
                    visit(port, "/callback?code=evil&state=wrong")
                        .await
                        .starts_with("HTTP/1.1 400")
                );
                page(port, "/callback?code=good-code&state=state-ok").await
            });
            let code = lb.wait_for_code(Duration::from_secs(5), rx).await.unwrap();
            assert_eq!(code, "good-code");
            let ok_page = cli.await.unwrap();
            assert!(ok_page.starts_with("HTTP/1.1 200"));
            assert!(ok_page.contains("Example App"));
        });
    }

    #[test]
    fn loopback_times_out_and_cancels_cleanly() {
        run(async {
            let lb_to = Loopback::bind("state-to", "Workspace", "Example App").await.unwrap();
            let (_tx, rx) = oneshot::channel();
            let to = lb_to.wait_for_code(Duration::from_millis(10), rx).await;
            assert_eq!(to, Err(ConnectError::TimedOut));

            let lb_c = Loopback::bind("state-cancel", "Workspace", "Example App").await.unwrap();
            let (tx_c, rx_c) = oneshot::channel();
            let _ = tx_c.send(());
            let cancelled = lb_c.wait_for_code(Duration::from_secs(30), rx_c).await;
            assert_eq!(cancelled, Err(ConnectError::Cancelled));
        });
    }

    #[test]
    fn huggingface_provider_uses_pkce_s256_and_expected_scopes() {
        let hf = Provider::huggingface(CLIENT);
        assert_eq!(hf.name, "Hugging Face");
        assert_eq!(hf.authorize_url, "https://huggingface.co/oauth/authorize");
        assert_eq!(hf.token_url, "https://huggingface.co/oauth/token");
        assert_eq!(hf.revoke_url.as_deref(), Some("https://huggingface.co/oauth/revoke"));
        assert_eq!(hf.client_id, CLIENT);
        assert_eq!(hf.scope, "openid profile read-repos write-repos manage-repos gated-repos");
        assert_eq!(hf.default_expires_in, 3600);
        assert_eq!(hf.denied_codes, vec![String::from("access_denied")]);

        let custom = Provider::huggingface_with_scopes(
            CLIENT,
            &[huggingface_scopes::OPENID, huggingface_scopes::PROFILE],
            &[huggingface_scopes::GATED_REPOS, huggingface_scopes::PROFILE],
        );
        assert_eq!(custom.scope, "openid profile gated-repos");

        let verifier = "test-pkce-verifier-value-with-enough-length-01234";
        let code_challenge = challenge(verifier);
        let auth_url = build_authorize_url(&hf, REDIRECT, "state-123", &code_challenge).unwrap();
        let parsed = url::Url::parse(&auth_url).unwrap();
        assert_eq!(parsed.origin().ascii_serialization(), "https://huggingface.co");
        assert_eq!(parsed.path(), "/oauth/authorize");
        let params: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(params.get("response_type").map(String::as_str), Some("code"));
        assert_eq!(params.get("client_id").map(String::as_str), Some(CLIENT));
        assert_eq!(params.get("redirect_uri").map(String::as_str), Some(REDIRECT));
        assert_eq!(
            params.get("scope").map(String::as_str),
            Some(huggingface_scopes::DEFAULT_SCOPE)
        );
        assert_eq!(params.get("state").map(String::as_str), Some("state-123"));
        assert_eq!(params.get("code_challenge_method").map(String::as_str), Some("S256"));
        assert_eq!(params.get("code_challenge"), Some(&code_challenge));
        assert!(!params.contains_key("client_secret"));
    }
}
