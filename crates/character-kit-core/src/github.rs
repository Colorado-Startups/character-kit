//! GitHub App RFC 8628 device flow and repository setup helpers.
//!
//! Pure Rust with zero Tauri dependencies. Device tokens stay inside [`GitHubAuth`] in native
//! memory so web layers only see [`PublicDevicePrompt`] and typed errors scrubbed of secrets.

use std::{collections::HashSet, fmt, sync::Mutex, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{cloudflare::scrub, oauth::Token};

/// GitHub App OAuth device authorization endpoint (RFC 8628).
pub const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
/// GitHub OAuth access-token exchange endpoint (RFC 8628).
pub const ACCESS_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
/// GitHub REST API v3 base URL.
pub const API_BASE: &str = "https://api.github.com";
/// RFC 8628 grant type used when polling GitHub for a user-approved token.
pub const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
/// Fallback GitHub App user token TTL (8 hours) when `expires_in` is omitted.
pub const DEFAULT_EXPIRES_IN: u64 = 8 * 3600;
/// Default User-Agent header sent to GitHub API endpoints.
pub const USER_AGENT: &str = "character-kit-core/1.0";

const MAX_ORG_PAGES: usize = 50;
const MAX_HTTP_BODY: usize = 2 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// Why a GitHub OAuth or REST operation failed. Secrets are scrubbed from `detail`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum GitHubError {
    BadInput(String),
    Expired,
    Denied,
    Cancelled,
    NotAuthenticated,
    Http { status: u16, detail: String },
    Network(String),
    InvalidResponse(String),
}

impl fmt::Display for GitHubError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadInput(msg) | Self::Network(msg) | Self::InvalidResponse(msg) => {
                f.write_str(msg)
            }
            Self::Expired => f.write_str("GitHub sign-in expired; start a new code"),
            Self::Denied => f.write_str("GitHub sign-in was cancelled or denied"),
            Self::Cancelled => f.write_str("GitHub sign-in was replaced or disconnected"),
            Self::NotAuthenticated => f.write_str("Connect GitHub first"),
            Self::Http { status, detail } => write!(f, "GitHub HTTP {status}: {detail}"),
        }
    }
}

impl std::error::Error for GitHubError {}

/// Web-safe portion of an RFC 8628 device prompt (omits `device_code`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicDevicePrompt {
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// Full RFC 8628 device prompt; redacts `device_code` in `Debug` output.
#[derive(Clone, PartialEq, Eq)]
pub struct DevicePrompt {
    device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

impl fmt::Debug for DevicePrompt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DevicePrompt")
            .field("device_code", &"[redacted]")
            .field("user_code", &self.user_code)
            .field("verification_uri", &self.verification_uri)
            .field("expires_in", &self.expires_in)
            .field("interval", &self.interval)
            .finish()
    }
}

impl DevicePrompt {
    /// Returns the raw `device_code` for native polling (never forward to web UI).
    pub fn device_code(&self) -> &str {
        &self.device_code
    }

    /// Returns the public user-facing fields suitable for UI rendering.
    pub fn public_view(&self) -> PublicDevicePrompt {
        PublicDevicePrompt {
            user_code: self.user_code.clone(),
            verification_uri: self.verification_uri.clone(),
            expires_in: self.expires_in,
            interval: self.interval,
        }
    }
}

/// Result of one low-level RFC 8628 token poll request.
pub enum PollOutcome {
    Pending,
    SlowDown { interval: u64 },
    Authorized(Token),
}

/// Staged OAuth device authorization waiting to be committed after durable persistence.
pub struct PendingAuthorization {
    token: Token,
    generation: u64,
}

impl fmt::Debug for PendingAuthorization {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PendingAuthorization(hidden)")
    }
}

impl PendingAuthorization {
    /// Returns the device-flow generation captured when this authorization began.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Exports raw token fields strictly for native keychain persistence (never exposed via IPC).
    pub fn export_token_snapshot(&self) -> Option<(String, Option<String>, u64)> {
        let bearer = self.token.bearer()?;
        let rem = self.token.remaining_secs();
        if rem == 0 {
            return None;
        }
        Some((bearer.to_owned(), self.token.refresh_token().map(ToOwned::to_owned), rem))
    }
}

/// Intermediate poll outcome holding an uncommitted [`PendingAuthorization`] until persisted.
#[derive(Debug)]
pub enum PollStage {
    Pending { interval: u64 },
    SlowDown { interval: u64 },
    Authorized(PendingAuthorization),
}

/// Public poll state returned by [`GitHubAuth::poll`]; holds no token material.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum PollStatus {
    Pending { interval: u64 },
    SlowDown { interval: u64 },
    Authorized,
}

#[derive(Clone)]
struct PendingDevice {
    device_code: String,
    interval: u64,
}

#[derive(Default)]
struct AuthState {
    generation: u64,
    pending: Option<PendingDevice>,
    token: Option<Token>,
}

/// Thread-safe native GitHub App device-flow state and in-memory token store.
#[derive(Default)]
pub struct GitHubAuth {
    state: Mutex<AuthState>,
}

impl GitHubAuth {
    /// Creates an empty signed-out [`GitHubAuth`] container.
    pub fn new() -> Self {
        Self::default()
    }

    /// Reserves a fresh device-flow generation synchronously, cancelling any prior pending attempt.
    pub fn begin_start(&self) -> u64 {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.generation = st.generation.wrapping_add(1);
        st.pending = None;
        st.generation
    }

    /// Starts a new GitHub App device login, invalidating any earlier attempt via generation guard.
    pub async fn start(
        &self,
        http: &reqwest::Client,
        device_code_url: &str,
        client_id: &str,
    ) -> Result<PublicDevicePrompt, GitHubError> {
        let generation = self.begin_start();
        self.start_from_generation(http, device_code_url, client_id, generation).await
    }

    /// Executes the device-code HTTP handshake for a pre-reserved `generation`.
    pub async fn start_from_generation(
        &self,
        http: &reqwest::Client,
        device_code_url: &str,
        client_id: &str,
        generation: u64,
    ) -> Result<PublicDevicePrompt, GitHubError> {
        let prompt = start_device_flow(http, device_code_url, client_id).await?;
        let public = prompt.public_view();
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.generation != generation {
            return Err(GitHubError::Cancelled);
        }
        st.pending =
            Some(PendingDevice { device_code: prompt.device_code, interval: prompt.interval });
        Ok(public)
    }

    /// Polls the pending device login once and returns [`PollStage::Authorized`] without mutating the active token yet.
    pub async fn poll_staged(
        &self,
        http: &reqwest::Client,
        token_url: &str,
        client_id: &str,
    ) -> Result<PollStage, GitHubError> {
        let (generation, pending) = {
            let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let Some(pending) = st.pending.clone() else {
                return Err(GitHubError::BadInput(String::from(
                    "Start a GitHub device code sign-in first",
                )));
            };
            (st.generation, pending)
        };
        let outcome =
            poll_device_flow(http, token_url, client_id, &pending.device_code, pending.interval)
                .await;
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.generation != generation {
            return Err(GitHubError::Cancelled);
        }
        match outcome {
            Ok(PollOutcome::Pending) => Ok(PollStage::Pending { interval: pending.interval }),
            Ok(PollOutcome::SlowDown { interval }) => {
                if let Some(p) = st.pending.as_mut() {
                    p.interval = interval;
                }
                Ok(PollStage::SlowDown { interval })
            }
            Ok(PollOutcome::Authorized(token)) => {
                st.pending = None;
                Ok(PollStage::Authorized(PendingAuthorization { token, generation }))
            }
            Err(err @ (GitHubError::Expired | GitHubError::Denied)) => {
                st.pending = None;
                Err(err)
            }
            Err(err) => Err(err),
        }
    }

    /// Returns `true` when neither disconnect nor a newer device login invalidated `generation`.
    pub fn is_generation_current(&self, generation: u64) -> bool {
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.generation == generation
    }

    /// Publishes `staged` as the active in-memory token unless `generation` was invalidated.
    pub fn commit_authorized(&self, staged: PendingAuthorization) -> Result<(), GitHubError> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.generation != staged.generation {
            return Err(GitHubError::Cancelled);
        }
        st.token = Some(staged.token);
        Ok(())
    }

    /// Polls the pending device login once and stores the token natively when approved.
    pub async fn poll(
        &self,
        http: &reqwest::Client,
        token_url: &str,
        client_id: &str,
    ) -> Result<PollStatus, GitHubError> {
        match self.poll_staged(http, token_url, client_id).await? {
            PollStage::Pending { interval } => Ok(PollStatus::Pending { interval }),
            PollStage::SlowDown { interval } => Ok(PollStatus::SlowDown { interval }),
            PollStage::Authorized(staged) => {
                self.commit_authorized(staged)?;
                Ok(PollStatus::Authorized)
            }
        }
    }

    /// Cancels any pending device login, clears stored token, and bumps generation.
    pub fn disconnect(&self) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.generation = st.generation.wrapping_add(1);
        st.pending = None;
        st.token = None;
    }

    /// Returns whether a valid, non-expired token is currently stored.
    pub fn has_token(&self) -> bool {
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.token.as_ref().and_then(Token::bearer).is_some()
    }

    /// Returns a cloned bearer token for native [`Api`] calls if signed in and unexpired.
    pub fn bearer(&self) -> Result<String, GitHubError> {
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(token) = st.token.as_ref() else {
            return Err(GitHubError::NotAuthenticated);
        };
        token.bearer().map(ToOwned::to_owned).ok_or(GitHubError::Expired)
    }

    /// Restores a still-valid [`Token`] loaded from native keychain persistence on startup.
    pub fn restore_token(&self, token: Token) {
        if token.bearer().is_none() {
            return;
        }
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.token = Some(token);
    }

    /// Exports raw token fields strictly for native keychain persistence (never exposed via IPC).
    pub fn export_token_snapshot(&self) -> Option<(String, Option<String>, u64)> {
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let token = st.token.as_ref()?;
        let bearer = token.bearer()?;
        let rem = token.remaining_secs();
        if rem == 0 {
            return None;
        }
        Some((bearer.to_owned(), token.refresh_token().map(ToOwned::to_owned), rem))
    }
}

fn validate_client_id(client_id: &str) -> Result<&str, GitHubError> {
    let trimmed = client_id.trim();
    if trimmed.is_empty()
        || trimmed.ends_with("_PENDING")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(GitHubError::BadInput(String::from("Invalid GitHub App client ID")));
    }
    if trimmed.starts_with("Ov") {
        return Err(GitHubError::BadInput(String::from(
            "Classic GitHub OAuth App client IDs (Ov...) are not supported; register a fine-grained GitHub App (Iv...) with Device Flow enabled",
        )));
    }
    Ok(trimmed)
}

/// Validates a repository name (`1..=63` lowercase ASCII letters, digits, or `-`).
pub fn validate_repo_name(name: &str) -> Result<String, GitHubError> {
    let clean = name.trim();
    let bytes = clean.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 63
        || bytes[0] == b'-'
        || bytes[bytes.len() - 1] == b'-'
        || !bytes.iter().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'))
    {
        return Err(GitHubError::BadInput(String::from(
            "Repository name must be 1 to 63 lowercase letters, digits, or hyphens",
        )));
    }
    Ok(clean.to_owned())
}

/// Validates a GitHub user or organization login (`1..=39` alphanumeric/hyphen, no `--`).
pub fn validate_org_name(name: &str) -> Result<String, GitHubError> {
    let clean = name.trim();
    let bytes = clean.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 39
        || bytes[0] == b'-'
        || bytes[bytes.len() - 1] == b'-'
        || clean.contains("--")
        || !bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-')
    {
        return Err(GitHubError::BadInput(String::from(
            "GitHub owner name must be 1 to 39 letters, digits, or single hyphens",
        )));
    }
    Ok(clean.to_owned())
}

/// Validates and splits `"owner/repo"` using [`validate_org_name`] and [`validate_repo_name`].
pub fn validate_full_name(full: &str) -> Result<(String, String), GitHubError> {
    let Some((owner, repo)) = full.trim().split_once('/') else {
        return Err(GitHubError::BadInput(String::from("Repository must use owner/name format")));
    };
    if repo.contains('/') {
        return Err(GitHubError::BadInput(String::from("Repository must use owner/name format")));
    }
    Ok((validate_org_name(owner)?, validate_repo_name(repo)?))
}

/// Validates a relative path used to seed a file into a GitHub repository.
pub fn validate_seed_path(path: &str) -> Result<String, GitHubError> {
    if path.is_empty()
        || path.starts_with('/')
        || path.ends_with('/')
        || path.contains('\\')
        || path.chars().any(|c| c == '\0' || c.is_control())
    {
        return Err(GitHubError::BadInput(String::from("Invalid repository seed file path")));
    }
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment == ".git" {
            return Err(GitHubError::BadInput(String::from("Unsafe path segment in seed file")));
        }
    }
    Ok(path.to_owned())
}

/// Validates a Git branch name used in workflow triggers and Git Data API calls.
pub fn validate_branch_name(branch: &str) -> Result<String, GitHubError> {
    if branch.is_empty()
        || branch.len() > 128
        || branch.starts_with('/')
        || branch.ends_with('/')
        || branch.starts_with('-')
        || branch.ends_with('.')
        || branch.contains("..")
        || branch.contains("//")
        || branch.contains("@{")
        || branch
            .split('/')
            .any(|seg| seg.is_empty() || seg.starts_with('.') || seg.ends_with(".lock"))
        || branch.chars().any(|c| {
            c.is_whitespace()
                || c.is_control()
                || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
        })
    {
        return Err(GitHubError::BadInput(String::from("Invalid Git branch name")));
    }
    Ok(branch.to_owned())
}

fn encode_ref_path(branch: &str) -> String {
    let mut url = url::Url::parse("https://api.github.com").expect("static URL");
    if let Ok(mut segs) = url.path_segments_mut() {
        for seg in branch.split('/') {
            segs.push(seg);
        }
    }
    url.path().trim_start_matches('/').to_owned()
}

fn escape_actions_glob(branch: &str) -> String {
    let mut escaped = String::with_capacity(branch.len());
    for ch in branch.chars() {
        if matches!(ch, '+' | '!' | ']' | '*' | '?' | '[' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

/// Formats validated branch names as a safe YAML bracketed quoted sequence (`["main"]`).
pub fn format_workflow_branch_filter(branches: &[&str]) -> Result<String, GitHubError> {
    if branches.is_empty() || branches.len() > 32 {
        return Err(GitHubError::BadInput(String::from("Provide between 1 and 32 branch names")));
    }
    let mut quoted = Vec::with_capacity(branches.len());
    for raw in branches {
        let clean = validate_branch_name(raw)?;
        let encoded = serde_json::to_string(&escape_actions_glob(&clean))
            .map_err(|e| GitHubError::BadInput(e.to_string()))?;
        quoted.push(encoded);
    }
    Ok(format!("[{}]", quoted.join(", ")))
}

async fn read_limited_text(
    mut resp: reqwest::Response,
    secret: &str,
) -> Result<String, GitHubError> {
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| GitHubError::Network(scrub(&e.without_url().to_string(), secret)))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_HTTP_BODY {
            return Err(GitHubError::InvalidResponse(String::from(
                "GitHub response exceeded size limit",
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    String::from_utf8(buf)
        .map_err(|_| GitHubError::InvalidResponse(String::from("GitHub response was not UTF-8")))
}

/// Initiates GitHub App RFC 8628 device authorization without requesting classic OAuth scopes.
pub async fn start_device_flow(
    http: &reqwest::Client,
    device_code_url: &str,
    client_id: &str,
) -> Result<DevicePrompt, GitHubError> {
    let clean_id = validate_client_id(client_id)?;
    let form = [("client_id", clean_id)];
    let resp = http
        .post(device_code_url)
        .timeout(REQUEST_TIMEOUT)
        .header("accept", "application/json")
        .header("user-agent", USER_AGENT)
        .form(&form)
        .send()
        .await
        .map_err(|e| GitHubError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    let text = read_limited_text(resp, "").await?;
    let val: Value = serde_json::from_str(&text).map_err(|_| {
        GitHubError::InvalidResponse(format!("Unreadable device flow response (HTTP {status})"))
    })?;
    if status >= 400 || val["error"].as_str().is_some() {
        let detail = val["error_description"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Device flow start failed");
        return Err(GitHubError::Http { status, detail: detail.to_owned() });
    }
    let Some(device_code) = val["device_code"].as_str().filter(|s| !s.is_empty()) else {
        return Err(GitHubError::InvalidResponse(String::from("Missing device_code")));
    };
    let Some(user_code) = val["user_code"].as_str().filter(|s| !s.is_empty()) else {
        return Err(GitHubError::InvalidResponse(String::from("Missing user_code")));
    };
    let Some(verification_uri) = val["verification_uri"].as_str().filter(|s| !s.is_empty()) else {
        return Err(GitHubError::InvalidResponse(String::from("Missing verification_uri")));
    };
    Ok(DevicePrompt {
        device_code: device_code.to_owned(),
        user_code: user_code.to_owned(),
        verification_uri: verification_uri.to_owned(),
        expires_in: val["expires_in"].as_u64().unwrap_or(900),
        interval: val["interval"].as_u64().unwrap_or(5).max(1),
    })
}

/// Executes one RFC 8628 device-token poll step and returns a [`PollOutcome`].
pub async fn poll_device_flow(
    http: &reqwest::Client,
    token_url: &str,
    client_id: &str,
    device_code: &str,
    prev_interval: u64,
) -> Result<PollOutcome, GitHubError> {
    let clean_id = validate_client_id(client_id)?;
    if device_code.trim().is_empty() {
        return Err(GitHubError::BadInput(String::from("Missing device_code")));
    }
    let form =
        [("client_id", clean_id), ("device_code", device_code), ("grant_type", DEVICE_GRANT)];
    let resp = http
        .post(token_url)
        .timeout(REQUEST_TIMEOUT)
        .header("accept", "application/json")
        .header("user-agent", USER_AGENT)
        .form(&form)
        .send()
        .await
        .map_err(|e| GitHubError::Network(scrub(&e.without_url().to_string(), device_code)))?;
    let status = resp.status().as_u16();
    let text = read_limited_text(resp, device_code).await?;
    let val: Value = serde_json::from_str(&text).map_err(|_| {
        GitHubError::InvalidResponse(format!("Unreadable device poll response (HTTP {status})"))
    })?;
    if let Some(access_token) = val["access_token"].as_str().filter(|s| !s.is_empty()) {
        let expires_in = val["expires_in"].as_u64().unwrap_or(DEFAULT_EXPIRES_IN);
        let refresh =
            val["refresh_token"].as_str().filter(|s| !s.is_empty()).map(ToOwned::to_owned);
        let token = Token::with_refresh(access_token.to_owned(), refresh, expires_in);
        return Ok(PollOutcome::Authorized(token));
    }
    match val["error"].as_str() {
        Some("authorization_pending") => Ok(PollOutcome::Pending),
        Some("slow_down") => {
            let interval = val["interval"].as_u64().unwrap_or(prev_interval.saturating_add(5));
            Ok(PollOutcome::SlowDown { interval })
        }
        Some("expired_token") => Err(GitHubError::Expired),
        Some("access_denied") => Err(GitHubError::Denied),
        other => {
            let detail =
                val["error_description"].as_str().or(other).unwrap_or("Device poll failed");
            Err(GitHubError::Http { status, detail: scrub(detail, device_code) })
        }
    }
}

/// Summary of one GitHub organization accessible to the signed-in user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrgEntry {
    pub login: String,
    #[serde(default)]
    pub description: Option<String>,
}

/// Summary of a created or reused GitHub repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoInfo {
    pub full_name: String,
    pub html_url: String,
    pub default_branch: String,
    pub private: bool,
}

/// One file to write in a single Git Data API seed commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeedFile {
    pub path: String,
    pub content: String,
}

/// GitHub REST v3 client backed by an in-memory user-to-server bearer token.
pub struct Api<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    pub bearer: &'a str,
    pub user_agent: &'a str,
}

impl<'a> Api<'a> {
    /// Targets GitHub's public REST API [`API_BASE`] with [`USER_AGENT`].
    pub fn new(http: &'a reqwest::Client, bearer: &'a str) -> Self {
        Self::with_base(http, API_BASE, bearer)
    }

    /// Targets a custom base URL (for mock tests) with [`USER_AGENT`].
    pub fn with_base(http: &'a reqwest::Client, base: &'a str, bearer: &'a str) -> Self {
        Self { http, base: base.trim_end_matches('/'), bearer, user_agent: USER_AGENT }
    }

    async fn json_call(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<(u16, Value), GitHubError> {
        let url = format!("{}{path}", self.base);
        let mut req = self
            .http
            .request(method, &url)
            .timeout(REQUEST_TIMEOUT)
            .header("authorization", format!("Bearer {}", self.bearer))
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .header("user-agent", self.user_agent);
        if let Some(payload) = body {
            let bytes =
                serde_json::to_vec(payload).map_err(|e| GitHubError::BadInput(e.to_string()))?;
            req = req.header("content-type", "application/json").body(bytes);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| GitHubError::Network(scrub(&e.without_url().to_string(), self.bearer)))?;
        let status = resp.status().as_u16();
        let text = read_limited_text(resp, self.bearer).await?;
        if text.trim().is_empty() {
            return Ok((status, Value::Null));
        }
        let val: Value = serde_json::from_str(&text).map_err(|_| {
            GitHubError::InvalidResponse(format!(
                "Unreadable GitHub JSON on {path} (HTTP {status})"
            ))
        })?;
        Ok((status, val))
    }

    fn http_err(&self, status: u16, val: &Value) -> GitHubError {
        if status == 401 {
            return GitHubError::Expired;
        }
        let detail = val["message"].as_str().unwrap_or("GitHub API error");
        GitHubError::Http { status, detail: scrub(detail, self.bearer) }
    }

    /// Returns the authenticated user's GitHub login (`GET /user`).
    pub async fn viewer_login(&self) -> Result<String, GitHubError> {
        let (status, val) = self.json_call(reqwest::Method::GET, "/user", None).await?;
        if status >= 400 {
            return Err(self.http_err(status, &val));
        }
        let Some(login) = val["login"].as_str().filter(|s| !s.is_empty()) else {
            return Err(GitHubError::InvalidResponse(String::from("Missing user login")));
        };
        Ok(login.to_owned())
    }

    async fn list_installation_orgs(&self) -> Result<Vec<OrgEntry>, GitHubError> {
        let mut orgs = Vec::new();
        let mut seen = HashSet::new();
        for page in 1..=MAX_ORG_PAGES {
            let path = format!("/user/installations?per_page=100&page={page}");
            let (status, val) = self.json_call(reqwest::Method::GET, &path, None).await?;
            if status >= 400 {
                return Err(self.http_err(status, &val));
            }
            let Some(batch) = val["installations"].as_array() else {
                return Err(GitHubError::InvalidResponse(String::from(
                    "Invalid /user/installations payload",
                )));
            };
            for inst in batch {
                let account = &inst["account"];
                if account["type"].as_str() == Some("Organization")
                    && let Some(login) = account["login"].as_str().filter(|s| !s.is_empty())
                    && seen.insert(login.to_owned())
                {
                    let description = account["description"].as_str().map(ToOwned::to_owned);
                    orgs.push(OrgEntry { login: login.to_owned(), description });
                }
            }
            if batch.len() < 100 {
                break;
            }
        }
        Ok(orgs)
    }

    /// Lists organizations accessible to the viewer, paginating up to 50 pages.
    ///
    /// GitHub App user access tokens (`ghu_...`) discover accessible organizations via
    /// `/user/installations`; other tokens query `/user/orgs` first and fall back to
    /// `/user/installations` when empty or HTTP 403.
    pub async fn list_orgs(&self) -> Result<Vec<OrgEntry>, GitHubError> {
        if self.bearer.starts_with("ghu_") {
            return self.list_installation_orgs().await;
        }
        let mut orgs = Vec::new();
        for page in 1..=MAX_ORG_PAGES {
            let path = format!("/user/orgs?per_page=100&page={page}");
            let (status, val) = self.json_call(reqwest::Method::GET, &path, None).await?;
            if status == 403 && page == 1 {
                let orig_err = self.http_err(status, &val);
                return match self.list_installation_orgs().await {
                    Ok(found) => Ok(found),
                    Err(GitHubError::Expired) => Err(GitHubError::Expired),
                    Err(_) => Err(orig_err),
                };
            }
            if status >= 400 {
                return Err(self.http_err(status, &val));
            }
            let batch: Vec<OrgEntry> = serde_json::from_value(val).map_err(|_| {
                GitHubError::InvalidResponse(String::from("Invalid /user/orgs payload"))
            })?;
            let count = batch.len();
            orgs.extend(batch);
            if count < 100 {
                break;
            }
        }
        if orgs.is_empty() {
            match self.list_installation_orgs().await {
                Ok(found) => return Ok(found),
                Err(GitHubError::Expired) => return Err(GitHubError::Expired),
                Err(GitHubError::Http { status: 403 | 404, .. }) => return Ok(Vec::new()),
                Err(err) => return Err(err),
            }
        }
        Ok(orgs)
    }

    /// Ensures a private repository exists under `owner` (or the viewer's user account).
    /// Refuses if a pre-existing repository with that name is public.
    pub async fn ensure_private_repo(
        &self,
        owner: Option<&str>,
        name: &str,
        description: &str,
    ) -> Result<RepoInfo, GitHubError> {
        let clean_name = validate_repo_name(name)?;
        let clean_owner = owner.map(validate_org_name).transpose()?;
        let endpoint = match &clean_owner {
            Some(org) => format!("/orgs/{org}/repos"),
            None => String::from("/user/repos"),
        };
        let payload = json!({
            "name": clean_name,
            "description": description,
            "private": true,
            "auto_init": true,
        });
        let (status, val) =
            self.json_call(reqwest::Method::POST, &endpoint, Some(&payload)).await?;
        if status < 400 {
            return parse_repo_info(val);
        }
        if status == 422 && already_exists_error(&val) {
            let owner_login = match clean_owner {
                Some(org) => org,
                None => self.viewer_login().await?,
            };
            let get_path = format!("/repos/{owner_login}/{clean_name}");
            let (get_status, existing) =
                self.json_call(reqwest::Method::GET, &get_path, None).await?;
            if get_status >= 400 {
                return Err(self.http_err(get_status, &existing));
            }
            let info = parse_repo_info(existing)?;
            if !info.private {
                return Err(GitHubError::BadInput(String::from(
                    "Existing repository is public; refusing to modify non-private repository",
                )));
            }
            return Ok(info);
        }
        Err(self.http_err(status, &val))
    }

    /// Writes `files` to `branch` in one atomic Git Data API commit (5 calls) and returns its SHA.
    pub async fn seed_files_single_commit(
        &self,
        owner: &str,
        repo: &str,
        branch: &str,
        message: &str,
        files: &[SeedFile],
    ) -> Result<String, GitHubError> {
        let clean_owner = validate_org_name(owner)?;
        let clean_repo = validate_repo_name(repo)?;
        let clean_branch = validate_branch_name(branch)?;
        let clean_msg = message.trim();
        if clean_msg.is_empty() {
            return Err(GitHubError::BadInput(String::from("Commit message cannot be empty")));
        }
        if files.is_empty() {
            return Err(GitHubError::BadInput(String::from("At least one seed file is required")));
        }
        let mut seen_paths = HashSet::with_capacity(files.len());
        let mut tree_entries = Vec::with_capacity(files.len());
        for file in files {
            let path = validate_seed_path(&file.path)?;
            if !seen_paths.insert(path.clone()) {
                return Err(GitHubError::BadInput(format!("Duplicate seed file path: {path}")));
            }
            tree_entries.push(json!({
                "path": path,
                "mode": "100644",
                "type": "blob",
                "content": file.content,
            }));
        }

        let encoded_branch = encode_ref_path(&clean_branch);
        let base_prefix = format!("/repos/{clean_owner}/{clean_repo}/git");
        let (s1, v1) = self
            .json_call(
                reqwest::Method::GET,
                &format!("{base_prefix}/ref/heads/{encoded_branch}"),
                None,
            )
            .await?;
        if s1 >= 400 {
            return Err(self.http_err(s1, &v1));
        }
        let base_sha = v1["object"]["sha"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| GitHubError::InvalidResponse(String::from("Missing ref object SHA")))?
            .to_owned();

        let (s2, v2) = self
            .json_call(reqwest::Method::GET, &format!("{base_prefix}/commits/{base_sha}"), None)
            .await?;
        if s2 >= 400 {
            return Err(self.http_err(s2, &v2));
        }
        let base_tree_sha = v2["tree"]["sha"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| GitHubError::InvalidResponse(String::from("Missing commit tree SHA")))?;

        let tree_payload = json!({ "base_tree": base_tree_sha, "tree": tree_entries });
        let (s3, v3) = self
            .json_call(reqwest::Method::POST, &format!("{base_prefix}/trees"), Some(&tree_payload))
            .await?;
        if s3 >= 400 {
            return Err(self.http_err(s3, &v3));
        }
        let new_tree_sha = v3["sha"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| {
            GitHubError::InvalidResponse(String::from("Missing created tree SHA"))
        })?;

        let commit_payload = json!({
            "message": clean_msg,
            "tree": new_tree_sha,
            "parents": [base_sha],
        });
        let (s4, v4) = self
            .json_call(
                reqwest::Method::POST,
                &format!("{base_prefix}/commits"),
                Some(&commit_payload),
            )
            .await?;
        if s4 >= 400 {
            return Err(self.http_err(s4, &v4));
        }
        let new_commit_sha = v4["sha"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| GitHubError::InvalidResponse(String::from("Missing commit SHA")))?
            .to_owned();

        let ref_payload = json!({ "sha": new_commit_sha });
        let (s5, v5) = self
            .json_call(
                reqwest::Method::PATCH,
                &format!("{base_prefix}/refs/heads/{encoded_branch}"),
                Some(&ref_payload),
            )
            .await?;
        if s5 >= 400 {
            return Err(self.http_err(s5, &v5));
        }
        Ok(new_commit_sha)
    }

    /// Ensures `target_branch` exists on `owner/repo`, branching from `base_branch` if missing.
    pub async fn ensure_branch(
        &self,
        owner: &str,
        repo: &str,
        base_branch: &str,
        target_branch: &str,
    ) -> Result<(), GitHubError> {
        let clean_owner = validate_org_name(owner)?;
        let clean_repo = validate_repo_name(repo)?;
        let clean_base = validate_branch_name(base_branch)?;
        let clean_target = validate_branch_name(target_branch)?;
        if clean_base == clean_target {
            return Ok(());
        }
        let encoded_base = encode_ref_path(&clean_base);
        let encoded_target = encode_ref_path(&clean_target);
        let prefix = format!("/repos/{clean_owner}/{clean_repo}/git");
        let (s_check, v_check) = self
            .json_call(reqwest::Method::GET, &format!("{prefix}/ref/heads/{encoded_target}"), None)
            .await?;
        if s_check < 400 {
            return Ok(());
        }
        if s_check != 404 {
            return Err(self.http_err(s_check, &v_check));
        }
        let (s_base, v_base) = self
            .json_call(reqwest::Method::GET, &format!("{prefix}/ref/heads/{encoded_base}"), None)
            .await?;
        if s_base >= 400 {
            return Err(self.http_err(s_base, &v_base));
        }
        let base_sha = v_base["object"]["sha"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| GitHubError::InvalidResponse(String::from("Missing base branch SHA")))?;
        let create_payload = json!({
            "ref": format!("refs/heads/{clean_target}"),
            "sha": base_sha,
        });
        let (s_create, v_create) = self
            .json_call(reqwest::Method::POST, &format!("{prefix}/refs"), Some(&create_payload))
            .await?;
        if s_create < 400 || (s_create == 422 && already_exists_error(&v_create)) {
            return Ok(());
        }
        Err(self.http_err(s_create, &v_create))
    }

    /// Enables pull-request creation/approval permission for GitHub Actions workflows.
    pub async fn enable_actions_pr_creation(
        &self,
        owner: &str,
        repo: &str,
    ) -> Result<(), GitHubError> {
        let clean_owner = validate_org_name(owner)?;
        let clean_repo = validate_repo_name(repo)?;
        let path = format!("/repos/{clean_owner}/{clean_repo}/actions/permissions/workflow");
        let payload = json!({ "can_approve_pull_request_reviews": true });
        let (status, val) = self.json_call(reqwest::Method::PUT, &path, Some(&payload)).await?;
        if status >= 400 {
            return Err(self.http_err(status, &val));
        }
        Ok(())
    }
}

fn parse_repo_info(val: Value) -> Result<RepoInfo, GitHubError> {
    serde_json::from_value(val)
        .map_err(|_| GitHubError::InvalidResponse(String::from("Invalid repository JSON response")))
}

fn already_exists_error(val: &Value) -> bool {
    if val["message"].as_str().is_some_and(|m| m.to_ascii_lowercase().contains("already exists")) {
        return true;
    }
    val["errors"].as_array().is_some_and(|errs| {
        errs.iter().any(|e| {
            e["message"].as_str().is_some_and(|m| m.to_ascii_lowercase().contains("already exists"))
        })
    })
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        future::Future,
        net::Ipv4Addr,
        sync::{Arc, Mutex},
    };

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    #[derive(Debug, Clone)]
    struct SeenReq {
        method_path: String,
        body: String,
    }

    struct MockReply {
        status: &'static str,
        body: String,
    }

    impl MockReply {
        fn json(status: &'static str, body: &str) -> Self {
            Self { status, body: body.to_owned() }
        }
    }

    async fn serve_mock(replies: Vec<MockReply>) -> (String, Arc<Mutex<Vec<SeenReq>>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let queue = Arc::new(Mutex::new(VecDeque::from(replies)));
        let seen_bg = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut sock, _) = match listener.accept().await {
                    Ok(pair) => pair,
                    Err(_) => break,
                };
                let mut raw = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                loop {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&tmp[..n]);
                    if header_end.is_none()
                        && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        header_end = Some(pos + 4);
                        let hdrs = String::from_utf8_lossy(&raw[..pos + 4]);
                        for line in hdrs.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_len = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    if let Some(end) = header_end
                        && raw.len() >= end + content_len
                    {
                        break;
                    }
                }
                let end = header_end.unwrap_or(raw.len());
                let hdrs = String::from_utf8_lossy(&raw[..end]);
                let first_line = hdrs.lines().next().unwrap_or_default();
                let method_path =
                    first_line.split_whitespace().take(2).collect::<Vec<_>>().join(" ");
                let body = String::from_utf8_lossy(&raw[end..]).into_owned();
                seen_bg.lock().unwrap().push(SeenReq { method_path, body });

                let reply = queue
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or_else(|| MockReply::json("500 Internal Server Error", "{}"));
                let resp = format!(
                    "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    reply.status,
                    reply.body.len(),
                    reply.body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                if queue.lock().unwrap().is_empty() {
                    break;
                }
            }
        });
        (format!("http://127.0.0.1:{port}"), seen)
    }

    #[test]
    fn quoted_branch_names_validate_and_serialize_as_workflow_filters() {
        let quoted = "release/it's-\"quoted\"";
        assert_eq!(validate_branch_name(quoted).unwrap(), quoted);
        assert_eq!(validate_branch_name("main\"evil").unwrap(), "main\"evil");
        assert_eq!(validate_branch_name("it's-main").unwrap(), "it's-main");
        assert_eq!(
            format_workflow_branch_filter(&[quoted]).unwrap(),
            r#"["release/it's-\"quoted\""]"#
        );
        assert_eq!(
            format_workflow_branch_filter(&["main\"evil", "it's-main"]).unwrap(),
            r#"["main\"evil", "it's-main"]"#
        );
        assert_eq!(encode_ref_path(quoted), "release/it's-%22quoted%22");
    }

    #[test]
    fn validators_enforce_length_traversal_and_branch_safety() {
        assert_eq!(validate_repo_name("my-site-1").unwrap(), "my-site-1");
        let max63 = "a".repeat(63);
        assert_eq!(validate_repo_name(&max63).unwrap(), max63);
        for bad in ["", "-bad", "bad-", "BadCase", "a/b", &"a".repeat(64)] {
            assert!(validate_repo_name(bad).is_err(), "{bad} should fail");
        }

        assert_eq!(validate_org_name("Colorado-Startups").unwrap(), "Colorado-Startups");
        for bad in ["", "-org", "org-", "a--b", &"o".repeat(40)] {
            assert!(validate_org_name(bad).is_err(), "{bad} should fail");
        }

        assert_eq!(validate_full_name("org/repo").unwrap(), ("org".into(), "repo".into()));
        assert!(validate_full_name("org/repo/extra").is_err());

        assert_eq!(
            validate_seed_path(".github/workflows/ci.yml").unwrap(),
            ".github/workflows/ci.yml"
        );
        for bad in ["", "/abs", "dir/", "../x", "a/./b", ".git/config", "a\\b", "a\0b"] {
            assert!(validate_seed_path(bad).is_err(), "{bad} should fail");
        }

        assert_eq!(
            format_workflow_branch_filter(&["main", "release/v1"]).unwrap(),
            r#"["main", "release/v1"]"#
        );
        assert_eq!(format_workflow_branch_filter(&["release#1"]).unwrap(), r#"["release#1"]"#);
        assert_eq!(
            format_workflow_branch_filter(&["release+stable"]).unwrap(),
            r#"["release\\+stable"]"#
        );
        assert_eq!(format_workflow_branch_filter(&["!hotfix"]).unwrap(), r#"["\\!hotfix"]"#);
        assert_eq!(
            format_workflow_branch_filter(&["1.0", "null", "release/été"]).unwrap(),
            r#"["1.0", "null", "release/été"]"#
        );
        assert_eq!(format_workflow_branch_filter(&["@"]).unwrap(), r#"["@"]"#);
        assert_eq!(encode_ref_path("release#1"), "release%231");
        assert_eq!(encode_ref_path("main%23"), "main%2523");
        for bad in [
            "main\nevil",
            "branch space",
            "-flag",
            "a..b",
            "a//b",
            "refs@{0}",
            "bad.lock",
            ".hidden",
            "a/.hidden",
            "trail.",
            "bad~1",
            "bad^1",
            "bad:1",
            "bad?1",
            "bad*1",
            "bad[1",
            "bad\\1",
        ] {
            assert!(format_workflow_branch_filter(&[bad]).is_err(), "{bad} should fail");
        }
        assert!(format_workflow_branch_filter(&[]).is_err());
    }

    #[test]
    fn client_id_rejects_classic_oauth_apps() {
        assert_eq!(validate_client_id("Iv1.testclient").unwrap(), "Iv1.testclient");
        assert_eq!(validate_client_id("Iv23liLiveApp123").unwrap(), "Iv23liLiveApp123");
        for bad in ["Ov23liTestClassicOauth", "Ov123", "APP_GH_CLIENT_ID_PENDING", ""] {
            assert!(validate_client_id(bad).is_err(), "{bad} should fail");
        }
    }

    #[test]
    fn list_orgs_supports_github_app_installations_and_fallbacks() {
        run(async {
            let mut page1 = String::from(r#"{"installations":["#);
            for i in 0..100 {
                if i > 0 {
                    page1.push(',');
                }
                if i == 0 {
                    page1.push_str(r#"{"account":{"login":"personal-user","type":"User"}}"#);
                } else {
                    page1.push_str(&format!(
                        r#"{{"account":{{"login":"inst-org-{i}","type":"Organization"}}}}"#
                    ));
                }
            }
            page1.push_str("]}");

            let (base, seen) = serve_mock(vec![
                // ghu_ token -> paginated /user/installations (page 1 = 100, page 2 = 2 incl. duplicate)
                MockReply::json("200 OK", &page1),
                MockReply::json(
                    "200 OK",
                    r#"{"installations":[{"account":{"login":"inst-org-1","type":"Organization"}},{"account":{"login":"inst-org-100","type":"Organization"}}]}"#,
                ),
                // non-ghu_ token -> /user/orgs 200 [] -> /user/installations returns org
                MockReply::json("200 OK", "[]"),
                MockReply::json(
                    "200 OK",
                    r#"{"installations":[{"account":{"login":"fallback-org","type":"Organization"}}]}"#,
                ),
                // non-ghu_ token -> /user/orgs 200 [] -> /user/installations 403 -> Ok([])
                MockReply::json("200 OK", "[]"),
                MockReply::json("403 Forbidden", r#"{"message":"Resource not accessible"}"#),
                // non-ghu_ token -> /user/orgs 403 -> /user/installations 404 -> original 403 error
                MockReply::json("403 Forbidden", r#"{"message":"Missing org scope"}"#),
                MockReply::json("404 Not Found", r#"{"message":"Not Found"}"#),
            ])
            .await;

            let http = reqwest::Client::new();
            let ghu_api = Api::with_base(&http, &base, "ghu_test_token");
            let ghu_orgs = ghu_api.list_orgs().await.unwrap();
            assert_eq!(ghu_orgs.len(), 100);
            assert_eq!(ghu_orgs[0].login, "inst-org-1");
            assert_eq!(ghu_orgs[99].login, "inst-org-100");

            let other_api = Api::with_base(&http, &base, "tok_fallback");
            let fallback_orgs = other_api.list_orgs().await.unwrap();
            assert_eq!(
                fallback_orgs,
                vec![OrgEntry { login: String::from("fallback-org"), description: None }]
            );

            let empty_orgs = other_api.list_orgs().await.unwrap();
            assert!(empty_orgs.is_empty());

            let err = other_api.list_orgs().await.unwrap_err();
            assert!(matches!(err, GitHubError::Http { status: 403, .. }));

            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[0].method_path, "GET /user/installations?per_page=100&page=1");
            assert_eq!(reqs[1].method_path, "GET /user/installations?per_page=100&page=2");
            assert_eq!(reqs[2].method_path, "GET /user/orgs?per_page=100&page=1");
            assert_eq!(reqs[3].method_path, "GET /user/installations?per_page=100&page=1");
        });
    }

    #[test]
    fn device_flow_omits_scope_handles_outcomes_and_disconnect() {
        run(async {
            let (base, seen) = serve_mock(vec![
                MockReply::json(
                    "200 OK",
                    r#"{"device_code":"secret-dc-1","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
                ),
                MockReply::json("200 OK", r#"{"error":"authorization_pending"}"#),
                MockReply::json("200 OK", r#"{"error":"slow_down","interval":10}"#),
                MockReply::json(
                    "200 OK",
                    r#"{"access_token":"ghu_fictional_token","refresh_token":"ghr_fictional_refresh","expires_in":28800}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"device_code":"secret-dc-2","user_code":"EFGH-5678","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
                ),
                MockReply::json("200 OK", r#"{"error":"expired_token"}"#),
            ])
            .await;

            let http = reqwest::Client::new();
            let auth = GitHubAuth::new();
            let prompt = auth
                .start(&http, &format!("{base}/login/device/code"), "Iv1.testclient")
                .await
                .unwrap();
            assert_eq!(prompt.user_code, "ABCD-1234");
            assert_eq!(
                auth.poll(&http, &format!("{base}/token"), "Iv1.testclient").await.unwrap(),
                PollStatus::Pending { interval: 5 }
            );
            assert_eq!(
                auth.poll(&http, &format!("{base}/token"), "Iv1.testclient").await.unwrap(),
                PollStatus::SlowDown { interval: 10 }
            );
            assert_eq!(
                auth.poll(&http, &format!("{base}/token"), "Iv1.testclient").await.unwrap(),
                PollStatus::Authorized
            );
            assert!(auth.has_token());
            assert_eq!(auth.bearer().unwrap(), "ghu_fictional_token");

            auth.disconnect();
            assert!(!auth.has_token());
            assert!(matches!(auth.bearer(), Err(GitHubError::NotAuthenticated)));

            let _ = auth
                .start(&http, &format!("{base}/login/device/code"), "Iv1.testclient")
                .await
                .unwrap();
            assert!(matches!(
                auth.poll(&http, &format!("{base}/token"), "Iv1.testclient").await,
                Err(GitHubError::Expired)
            ));

            let reqs = seen.lock().unwrap();
            assert!(
                !reqs[0].body.contains("scope"),
                "GitHub App device flow must omit classic scope: {}",
                reqs[0].body
            );
            assert!(reqs[0].body.contains("client_id=Iv1.testclient"));
            assert!(reqs[1].body.contains("device_code=secret-dc-1"));
        });
    }

    #[test]
    fn device_prompt_redacts_device_code_in_debug_and_rejects_denied() {
        run(async {
            let (base, _) = serve_mock(vec![
                MockReply::json(
                    "200 OK",
                    r#"{"device_code":"secret-dc-9","user_code":"WXYZ-0000","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
                ),
                MockReply::json("200 OK", r#"{"error":"access_denied"}"#),
            ])
            .await;
            let http = reqwest::Client::new();
            let prompt =
                start_device_flow(&http, &format!("{base}/device"), "Iv1.ok").await.unwrap();
            assert!(!format!("{prompt:?}").contains("secret-dc-9"));
            let err = poll_device_flow(
                &http,
                &format!("{base}/token"),
                "Iv1.ok",
                prompt.device_code(),
                5,
            )
            .await;
            assert!(matches!(err, Err(GitHubError::Denied)));
        });
    }

    #[test]
    fn api_handles_orgs_private_repo_single_commit_and_actions_pr_creation() {
        run(async {
            let mut page1 = String::from("[");
            for i in 0..100 {
                if i > 0 {
                    page1.push(',');
                }
                page1.push_str(&format!(r#"{{"login":"org-{i}","description":null}}"#));
            }
            page1.push(']');

            let (base, seen) = serve_mock(vec![
                MockReply::json("200 OK", &page1),
                MockReply::json("200 OK", r#"[{"login":"org-100","description":"Final"}]"#),
                MockReply::json("422 Unprocessable Entity", r#"{"message":"Repository creation failed.","errors":[{"message":"name already exists on this account"}]}"#),
                MockReply::json("200 OK", r#"{"login":"viewer-1"}"#),
                MockReply::json("200 OK", r#"{"full_name":"viewer-1/site-one","html_url":"https://github.com/viewer-1/site-one","default_branch":"main","private":true}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"basecommit111"}}"#),
                MockReply::json("200 OK", r#"{"tree":{"sha":"basetree222"}}"#),
                MockReply::json("201 Created", r#"{"sha":"newtree333"}"#),
                MockReply::json("201 Created", r#"{"sha":"newcommit444"}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"newcommit444"}}"#),
                MockReply::json("204 No Content", ""),
                // Case 2: public existing repo must be refused
                MockReply::json("422 Unprocessable Entity", r#"{"message":"name already exists"}"#),
                MockReply::json("200 OK", r#"{"full_name":"org-0/public-one","html_url":"https://github.com/org-0/public-one","default_branch":"main","private":false}"#),
            ])
            .await;

            let http = reqwest::Client::new();
            let api = Api::with_base(&http, &base, "secret-ghu-token");

            let orgs = api.list_orgs().await.unwrap();
            assert_eq!(orgs.len(), 101);
            assert_eq!(orgs[100].login, "org-100");

            let info = api.ensure_private_repo(None, "site-one", "desc").await.unwrap();
            assert!(info.private);
            assert_eq!(info.full_name, "viewer-1/site-one");

            let sha = api
                .seed_files_single_commit(
                    "viewer-1",
                    "site-one",
                    "main",
                    "Seed project",
                    &[
                        SeedFile { path: String::from("README.md"), content: String::from("# Hi") },
                        SeedFile {
                            path: String::from(".github/workflows/deploy.yml"),
                            content: String::from("on: push"),
                        },
                    ],
                )
                .await
                .unwrap();
            assert_eq!(sha, "newcommit444");

            api.enable_actions_pr_creation("viewer-1", "site-one").await.unwrap();

            let err =
                api.ensure_private_repo(Some("org-0"), "public-one", "desc").await.unwrap_err();
            assert!(matches!(err, GitHubError::BadInput(_)));

            let dup_err = api
                .seed_files_single_commit(
                    "viewer-1",
                    "site-one",
                    "main",
                    "dup",
                    &[
                        SeedFile { path: String::from("a.txt"), content: String::from("1") },
                        SeedFile { path: String::from("a.txt"), content: String::from("2") },
                    ],
                )
                .await
                .unwrap_err();
            assert!(matches!(dup_err, GitHubError::BadInput(_)));

            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[5].method_path, "GET /repos/viewer-1/site-one/git/ref/heads/main");
            assert_eq!(reqs[7].method_path, "POST /repos/viewer-1/site-one/git/trees");
            assert!(reqs[7].body.contains(r#""base_tree":"basetree222""#));
            assert_eq!(
                reqs[10].method_path,
                "PUT /repos/viewer-1/site-one/actions/permissions/workflow"
            );
            assert!(reqs[10].body.contains(r#""can_approve_pull_request_reviews":true"#));
        });
    }

    #[test]
    fn returned_quoted_nested_default_branch_reaches_one_nonforced_ref_update() {
        run(async {
            let quoted_branch = "release/it's-\"quoted\"";
            let encoded_branch = "release/it's-%22quoted%22";
            let repo_body = format!(
                r#"{{"full_name":"viewer-1/site-one","html_url":"https://example.invalid/viewer-1/site-one","default_branch":{},"private":true}}"#,
                serde_json::to_string(quoted_branch).unwrap()
            );
            let (base, seen) = serve_mock(vec![
                MockReply::json("201 Created", &repo_body),
                MockReply::json("200 OK", r#"{"object":{"sha":"basecommit111"}}"#),
                MockReply::json("200 OK", r#"{"tree":{"sha":"basetree222"}}"#),
                MockReply::json("201 Created", r#"{"sha":"newtree333"}"#),
                MockReply::json("201 Created", r#"{"sha":"newcommit444"}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"newcommit444"}}"#),
            ])
            .await;
            let http = reqwest::Client::new();
            let api = Api::with_base(&http, &base, "tok-1");

            let info = api.ensure_private_repo(None, "site-one", "desc").await.unwrap();
            assert_eq!(info.default_branch, quoted_branch);
            let sha = api
                .seed_files_single_commit(
                    "viewer-1",
                    "site-one",
                    &info.default_branch,
                    "Seed project",
                    &[SeedFile { path: String::from("README.md"), content: String::from("# Hi") }],
                )
                .await
                .unwrap();
            assert_eq!(sha, "newcommit444");

            let reqs = seen.lock().unwrap();
            assert_eq!(reqs.len(), 6);
            assert_eq!(reqs[0].method_path, "POST /user/repos");
            assert_eq!(
                reqs[1].method_path,
                format!("GET /repos/viewer-1/site-one/git/ref/heads/{encoded_branch}")
            );
            assert_eq!(
                reqs[5].method_path,
                format!("PATCH /repos/viewer-1/site-one/git/refs/heads/{encoded_branch}")
            );
            let patch_reqs: Vec<_> =
                reqs.iter().filter(|req| req.method_path.starts_with("PATCH ")).collect();
            assert_eq!(patch_reqs.len(), 1);
            let patch_body: Value = serde_json::from_str(&patch_reqs[0].body).unwrap();
            assert_eq!(patch_body["sha"].as_str(), Some("newcommit444"));
            assert!(patch_body.get("force").is_none());
        });
    }

    #[test]
    fn errors_scrub_bearer_tokens() {
        run(async {
            let token = "ghu_very_secret_value_123";
            let (base, _) = serve_mock(vec![MockReply::json(
                "500 Internal Server Error",
                &format!(r#"{{"message":"upstream failed with {token}"}}"#),
            )])
            .await;
            let http = reqwest::Client::new();
            let api = Api::with_base(&http, &base, token);
            let err = api.viewer_login().await.unwrap_err();
            let rendered = err.to_string();
            assert!(!rendered.contains(token), "bearer leaked in error: {rendered}");
            assert!(rendered.contains("..."));
        });
    }

    #[test]
    fn ensure_branch_creates_missing_branch_from_base_and_skips_same_branch() {
        run(async {
            let (base, seen) = serve_mock(vec![
                MockReply::json("404 Not Found", r#"{"message":"Reference does not exist"}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"basecommit999"}}"#),
                MockReply::json("201 Created", r#"{"ref":"refs/heads/preview"}"#),
            ])
            .await;
            let http = reqwest::Client::new();
            let api = Api::with_base(&http, &base, "tok-1");
            api.ensure_branch("org-a", "site-one", "main", "main").await.unwrap();
            api.ensure_branch("org-a", "site-one", "main", "preview").await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(reqs.len(), 3);
            assert_eq!(reqs[2].method_path, "POST /repos/org-a/site-one/git/refs");
            assert!(reqs[2].body.contains(r#""ref":"refs/heads/preview""#));
            assert!(reqs[2].body.contains(r#""sha":"basecommit999""#));
        });
    }

    #[test]
    fn ensure_branch_and_seed_percent_encode_hash_in_ref_paths() {
        run(async {
            let (base, seen) = serve_mock(vec![
                MockReply::json("404 Not Found", r#"{"message":"Reference does not exist"}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"basecommit999"}}"#),
                MockReply::json("201 Created", r#"{"ref":"refs/heads/release#1"}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"basecommit999"}}"#),
                MockReply::json("200 OK", r#"{"tree":{"sha":"basetree111"}}"#),
                MockReply::json("201 Created", r#"{"sha":"newtree222"}"#),
                MockReply::json("201 Created", r#"{"sha":"newcommit333"}"#),
                MockReply::json("200 OK", r#"{"object":{"sha":"newcommit333"}}"#),
            ])
            .await;
            let http = reqwest::Client::new();
            let api = Api::with_base(&http, &base, "tok-1");
            api.ensure_branch("org-a", "site-one", "main", "release#1").await.unwrap();
            let sha = api
                .seed_files_single_commit(
                    "org-a",
                    "site-one",
                    "release#1",
                    "Seed hash branch",
                    &[SeedFile { path: String::from("README.md"), content: String::from("# Hi") }],
                )
                .await
                .unwrap();
            assert_eq!(sha, "newcommit333");
            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[0].method_path, "GET /repos/org-a/site-one/git/ref/heads/release%231");
            assert_eq!(reqs[3].method_path, "GET /repos/org-a/site-one/git/ref/heads/release%231");
            assert_eq!(
                reqs[7].method_path,
                "PATCH /repos/org-a/site-one/git/refs/heads/release%231"
            );
        });
    }
}
