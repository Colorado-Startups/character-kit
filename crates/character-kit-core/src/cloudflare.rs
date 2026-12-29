//! Cloudflare setup and deploy lifecycle on the buyer's own Cloudflare account.
//!
//! Every call runs in native Rust: the web layer cannot reach `api.cloudflare.com` and never sees
//! the Cloudflare bearer token or Worker secret values. No function hardcodes an app identifier.

use std::{fmt, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Cloudflare API v4 base URL.
pub const API: &str = "https://api.cloudflare.com/client/v4";
/// Workers per account on the Cloudflare Workers Free plan.
pub const FREE_WORKERS_LIMIT: usize = 100;
/// D1 databases per account on the Cloudflare Workers Free plan.
pub const FREE_D1_LIMIT: usize = 10;
/// Cron triggers per account on the Cloudflare Workers Free plan.
pub const FREE_CRONS_LIMIT: usize = 5;

const MAX_ACCOUNT_PAGES: u64 = 20;
const LIVE_CALL_TIMEOUT: Duration = Duration::from_secs(10);
const NOT_FOUND: u64 = 10007;
const NOT_ENTITLED: u64 = 10015;
const KV_ALREADY_EXISTS: u64 = 10014;
const ROUTING_ERROR: u64 = 7003;
const PLAN_LIMITS: [u64; 4] = [10027, 10037, 10054, 10055];

pub use crate::room_deploy::*;

/// One Cloudflare account reachable by the token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub name: String,
}

/// One Worker script summary returned by Cloudflare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerScript {
    pub id: String,
    #[serde(default)]
    pub migration_tag: Option<String>,
}

/// One D1 database record returned by Cloudflare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct D1Database {
    pub uuid: String,
    pub name: String,
}

/// One Workers KV namespace record returned by Cloudflare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KvNamespace {
    pub id: String,
    pub title: String,
}

/// One Cloudflare DNS zone record returned by Cloudflare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Zone {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub status: Option<String>,
}

/// One Worker custom domain attachment returned by Cloudflare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomDomain {
    pub id: String,
    pub zone_id: String,
    #[serde(default)]
    pub zone_name: Option<String>,
    pub hostname: String,
    pub service: String,
    #[serde(default)]
    pub environment: Option<String>,
}

/// One Worker zone route record returned by Cloudflare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerRoute {
    pub id: String,
    pub pattern: String,
    #[serde(default)]
    pub script: Option<String>,
}

/// Declarative custom-domain or zone-route attachment for a deployed Worker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum WorkerAttachment {
    CustomDomain {
        hostname: String,
        #[serde(default)]
        zone_id: Option<String>,
        #[serde(default)]
        environment: Option<String>,
    },
    Route {
        pattern: String,
        #[serde(default)]
        zone_id: Option<String>,
    },
}

/// One ordered SQL migration applied through Cloudflare's D1 ledger (`d1_migrations`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct D1Migration {
    pub name: String,
    pub sql: String,
}

/// One static asset to publish via Cloudflare's direct-upload assets session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StaticAsset<'a> {
    pub path: &'a str,
    pub content_type: &'a str,
    pub bytes: &'a [u8],
}

/// Observed resource counts on a buyer's Cloudflare account before deploy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountUsage {
    pub workers: usize,
    pub d1_databases: usize,
    pub cron_triggers: usize,
}

/// Pre-deploy free-plan check result: observed usage plus non-fatal warnings when optional reads lack
/// permission (for example a Workers-only OAuth token checking D1 or schedules).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FreePlanCheck {
    pub usage: AccountUsage,
    pub warnings: Vec<String>,
}

/// Backoff rules when Cloudflare answers HTTP 429 Too Many Requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetryPolicy {
    pub max_retries: u32,
    pub default_delay: Duration,
    pub max_delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_retries: 3,
            default_delay: Duration::from_secs(1),
            max_delay: Duration::from_secs(30),
        }
    }
}

/// Why a Cloudflare operation stopped. `detail` is scrubbed so tokens and secret values never leak.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum DeployError {
    /// No token saved yet.
    NotConnected,
    /// HTTP 401 from Cloudflare: reconnect or refresh the token.
    Expired,
    /// HTTP 403 or code 10015: the token lacks permission or entitlement on this account.
    NoAccess,
    /// The token reaches zero Cloudflare accounts.
    NoAccount,
    /// A Cloudflare free-plan quota or payload size limit was reached.
    PlanLimit(String),
    /// Cloudflare continued returning HTTP 429 after exhausting `RetryPolicy`.
    RateLimited(String),
    /// Network timeout, 5xx answer, or unreadable JSON from Cloudflare.
    Network(String),
    /// Cloudflare rejected the request with a 4xx API refusal.
    Refused(String),
    /// Invalid local input such as a malformed account ID, Worker name, or UUID.
    Local(String),
    /// The account has no `workers.dev` subdomain enabled yet.
    NoSubdomain,
    /// A Worker with the same name and incompatible migration state already exists.
    NameTaken,
    /// The Worker uploaded, then a follow-up step (`app-secret`, `address`) failed.
    HalfDone { step: String, cause: Box<DeployError> },
}

impl fmt::Display for DeployError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotConnected => {
                f.write_str("Connect Cloudflare or save a Cloudflare API token first")
            }
            Self::Expired => f.write_str("Cloudflare session expired; reconnect and try again"),
            Self::NoAccess => f.write_str("Cloudflare denied access for this resource"),
            Self::NoAccount => f.write_str("No Cloudflare account is reachable with this token"),
            Self::PlanLimit(msg)
            | Self::RateLimited(msg)
            | Self::Network(msg)
            | Self::Refused(msg)
            | Self::Local(msg) => f.write_str(msg),
            Self::NoSubdomain => {
                f.write_str("Enable a workers.dev subdomain in Cloudflare Workers & Pages first")
            }
            Self::NameTaken => f.write_str("A different Worker already uses this name"),
            Self::HalfDone { step, cause } => write!(f, "Deploy stopped at {step}: {cause}"),
        }
    }
}

impl std::error::Error for DeployError {}

/// Validates a 32-hex-digit Cloudflare account ID.
pub fn validate_account_id(id: &str) -> Result<&str, DeployError> {
    let trimmed = id.trim();
    if trimmed.len() == 32 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(trimmed)
    } else {
        Err(DeployError::Local(String::from("Invalid Cloudflare account ID format")))
    }
}

fn validate_dns_label(
    raw: &str,
    min_len: usize,
    allow_underscore: bool,
    err: &str,
) -> Result<String, DeployError> {
    let clean = raw.trim().to_ascii_lowercase();
    let valid = clean.bytes().all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || (allow_underscore && b == b'_')
    });
    if clean.len() < min_len
        || clean.len() > 63
        || !valid
        || clean.starts_with('-')
        || clean.ends_with('-')
    {
        return Err(DeployError::Local(String::from(err)));
    }
    Ok(clean)
}

/// Validates and normalizes a Cloudflare Worker script name (`1..=63` lowercase/digit/hyphen).
pub fn validate_script_name(name: &str) -> Result<String, DeployError> {
    validate_dns_label(name, 1, false, "Worker script name must use letters, digits, or hyphens")
}

/// Validates and normalizes a `workers.dev` subdomain (`1..=63` lowercase/digit/hyphen).
pub fn validate_subdomain(subdomain: &str) -> Result<String, DeployError> {
    validate_dns_label(
        subdomain,
        1,
        false,
        "Cloudflare workers.dev subdomain must use letters, digits, or hyphens",
    )
}

/// Validates a 36-character Cloudflare D1 database UUID.
pub fn validate_d1_database_id(id: &str) -> Result<&str, DeployError> {
    let trimmed = id.trim();
    let ok = trimmed.len() == 36
        && trimmed.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    if ok {
        Ok(trimmed)
    } else {
        Err(DeployError::Local(String::from("Invalid Cloudflare D1 database UUID")))
    }
}

/// Validates a Cloudflare D1 database name (`1..=63`, starts alphanumeric, allows `_` and `-`).
pub fn validate_d1_name(name: &str) -> Result<String, DeployError> {
    let clean = name.trim();
    let bytes = clean.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 63
        || !bytes[0].is_ascii_alphanumeric()
        || !bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
    {
        return Err(DeployError::Local(String::from(
            "D1 database name must start with a letter or digit (max 63 chars)",
        )));
    }
    Ok(clean.to_owned())
}

/// Validates an R2 bucket name (`3..=63` lowercase/digit/hyphen).
pub fn validate_r2_bucket_name(name: &str) -> Result<String, DeployError> {
    validate_dns_label(name, 3, false, "R2 bucket name must be 3 to 63 lowercase letters or digits")
}

/// Validates a 32-hex-digit Cloudflare KV namespace ID.
pub fn validate_kv_namespace_id(id: &str) -> Result<&str, DeployError> {
    let trimmed = id.trim();
    if trimmed.len() == 32 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(trimmed)
    } else {
        Err(DeployError::Local(String::from("Invalid Cloudflare KV namespace ID format")))
    }
}

/// Validates a Cloudflare KV namespace title (`1..=64` chars, starts alphanumeric, allows `-`, `_`, `.`).
pub fn validate_kv_namespace_title(title: &str) -> Result<String, DeployError> {
    let clean = title.trim();
    let bytes = clean.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 64
        || !bytes[0].is_ascii_alphanumeric()
        || !bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_' || *b == b'.')
    {
        return Err(DeployError::Local(String::from(
            "KV namespace title must start with a letter or digit (max 64 chars)",
        )));
    }
    Ok(clean.to_owned())
}

/// Validates a 32-hex-digit Cloudflare zone ID.
pub fn validate_zone_id(id: &str) -> Result<&str, DeployError> {
    let trimmed = id.trim();
    if trimmed.len() == 32 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(trimmed)
    } else {
        Err(DeployError::Local(String::from("Invalid Cloudflare zone ID format")))
    }
}

/// Validates a Cloudflare Worker environment name (`1..=63` lowercase/digit/hyphen/underscore).
pub fn validate_worker_environment(env: &str) -> Result<String, DeployError> {
    let clean = env.trim().to_ascii_lowercase();
    let bytes = clean.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 63
        || !bytes[0].is_ascii_alphanumeric()
        || !bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
    {
        return Err(DeployError::Local(String::from("Invalid Worker environment name")));
    }
    Ok(clean)
}

/// Validates and normalizes a fully qualified RFC 1035 hostname (no wildcards, IPs, or local names).
pub fn validate_hostname(host: &str) -> Result<String, DeployError> {
    let clean = host.trim().to_ascii_lowercase();
    if clean.is_empty()
        || clean.len() > 253
        || clean.contains('*')
        || clean.contains("://")
        || clean.contains('/')
        || clean.contains(':')
        || clean.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(DeployError::Local(String::from("Invalid Cloudflare hostname")));
    }
    if clean.parse::<std::net::IpAddr>().is_ok() {
        return Err(DeployError::Local(String::from("Hostname cannot be an IP address literal")));
    }
    if clean == "localhost"
        || clean.ends_with(".localhost")
        || clean.ends_with(".local")
        || clean.ends_with(".internal")
    {
        return Err(DeployError::Local(String::from("Hostname cannot target a local domain")));
    }
    let labels: Vec<&str> = clean.split('.').collect();
    if labels.len() < 2 {
        return Err(DeployError::Local(String::from("Hostname must include at least two labels")));
    }
    for label in labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(DeployError::Local(String::from("Invalid label in Cloudflare hostname")));
        }
    }
    Ok(clean)
}

/// Validates and normalizes a Cloudflare Worker route pattern (`host/path` or `*.host/path`).
pub fn validate_route_pattern(pattern: &str) -> Result<String, DeployError> {
    let trimmed = pattern.trim();
    if trimmed.is_empty()
        || trimmed.contains("://")
        || trimmed
            .chars()
            .any(|c| matches!(c, '@' | '?' | '#' | '\\') || c.is_whitespace() || c.is_control())
    {
        return Err(DeployError::Local(String::from("Invalid Cloudflare Worker route pattern")));
    }
    let (raw_host, raw_path) = match trimmed.split_once('/') {
        Some((h, p)) => (h, Some(p)),
        None => (trimmed, None),
    };
    let lower_host = raw_host.to_ascii_lowercase();
    let (wildcard_prefix, base_host) = match lower_host.strip_prefix("*.") {
        Some(rest) => ("*.", rest),
        None => ("", lower_host.as_str()),
    };
    let clean_base = validate_hostname(base_host)?;
    if let Some(path) = raw_path {
        let full_path = format!("/{path}");
        if full_path.contains("//") || full_path.contains("..") {
            return Err(DeployError::Local(String::from(
                "Invalid path segment in Worker route pattern",
            )));
        }
        Ok(format!("{wildcard_prefix}{clean_base}{full_path}"))
    } else {
        Ok(format!("{wildcard_prefix}{clean_base}"))
    }
}

/// Extracts the validated non-wildcard base hostname from a Worker route pattern for zone lookup.
pub fn extract_route_hostname(pattern: &str) -> Result<String, DeployError> {
    let clean = validate_route_pattern(pattern)?;
    let host_part = clean.split('/').next().unwrap_or(&clean);
    let base = host_part.strip_prefix("*.").unwrap_or(host_part);
    Ok(base.to_owned())
}

/// Validates a SQL identifier (`table_name`, binding check) so arbitrary SQL cannot be injected.
pub fn validate_sql_identifier(name: &str) -> Result<&str, DeployError> {
    let trimmed = name.trim();
    let bytes = trimmed.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 64
        || !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        || !bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'_')
    {
        return Err(DeployError::Local(String::from("Invalid SQL identifier")));
    }
    Ok(trimmed)
}

/// Validates a Cloudflare Worker secret binding name (`1..=128` ASCII alphanumeric or `_`).
pub fn validate_secret_name(name: &str) -> Result<&str, DeployError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(DeployError::Local(String::from("Invalid Worker secret name")));
    }
    Ok(trimmed)
}

/// Validates an optional relative Worker health-check path, defaulting `None` or blank to `/api/health`.
pub fn validate_health_path(raw: Option<&str>) -> Result<String, DeployError> {
    let Some(path) = raw.filter(|s| !s.trim().is_empty()) else {
        return Ok(String::from("/api/health"));
    };
    if !path.starts_with('/')
        || path.contains("//")
        || path.contains("..")
        || path
            .chars()
            .any(|c| matches!(c, '@' | '?' | '#' | '\\') || c.is_whitespace() || c.is_control())
    {
        return Err(DeployError::Local(String::from("Invalid Worker health path")));
    }
    Ok(path.to_owned())
}

/// First 32 lowercase hex characters of SHA-256 over raw asset bytes.
pub fn asset_hash_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex[..32].to_owned()
}

/// First 32 lowercase hex characters of SHA-256 over `(content_type, bytes)`, so identical bytes
/// with distinct MIME types get distinct manifest hashes.
pub fn asset_manifest_hash_hex(content_type: &str, bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update((content_type.len() as u64).to_le_bytes());
    hasher.update(content_type.as_bytes());
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex[..32].to_owned()
}

/// Constructs `https://<script>.<subdomain>.workers.dev` after validating both components.
pub fn worker_url(script: &str, subdomain: &str) -> Result<String, DeployError> {
    let clean_script = validate_script_name(script)?;
    let clean_sub = validate_subdomain(subdomain)?;
    Ok(format!("https://{clean_script}.{clean_sub}.workers.dev"))
}

/// Replaces any non-empty occurrence of `secret` in `msg` with `...`.
pub fn scrub(msg: &str, secret: &str) -> String {
    if secret.is_empty() { msg.to_owned() } else { msg.replace(secret, "...") }
}

/// Wraps a failure that occurs after the Worker script upload succeeded.
pub fn half_done(step: &'static str) -> impl FnOnce(DeployError) -> DeployError {
    move |cause| DeployError::HalfDone { step: String::from(step), cause: Box::new(cause) }
}

fn json_body(value: &Value) -> Result<(String, Vec<u8>), DeployError> {
    serde_json::to_vec(value)
        .map(|bytes| (String::from("application/json"), bytes))
        .map_err(|e| DeployError::Local(e.to_string()))
}

fn secret_body(name: &str, value: &str) -> Result<(String, Vec<u8>), DeployError> {
    json_body(&json!({ "name": name, "text": value, "type": "secret_text" }))
}

fn api_errors(answer: &Value) -> &[Value] {
    answer["errors"].as_array().map(Vec::as_slice).unwrap_or_default()
}

fn has_code(errors: &[Value], codes: &[u64]) -> bool {
    errors.iter().filter_map(|e| e["code"].as_u64()).any(|code| codes.contains(&code))
}

fn retry_delay(header: Option<&str>, policy: RetryPolicy) -> Duration {
    let parsed = header.and_then(|raw| raw.trim().parse::<u64>().ok()).map(Duration::from_secs);
    let delay = parsed.unwrap_or(policy.default_delay);
    delay.min(policy.max_delay)
}

fn random_boundary(prefix: &str) -> Result<String, DeployError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| DeployError::Local(e.to_string()))?;
    let mut out = String::with_capacity(prefix.len() + 32);
    out.push_str(prefix);
    for byte in bytes {
        use fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    Ok(out)
}

/// Polls `{url}{path}` with unauthenticated GETs until it returns HTTP 2xx JSON (and matches
/// `expected_issuer` if provided).
pub async fn wait_for_health(
    http: &reqwest::Client,
    url: &str,
    path: &str,
    expected_issuer: Option<&str>,
    tries: u32,
    gap: Duration,
) -> Result<Value, String> {
    let clean_url = url.trim_end_matches('/');
    let clean_path = validate_health_path(Some(path)).map_err(|e| e.to_string())?;
    let target = format!("{clean_url}{clean_path}");
    let mut last_reason = String::from("no try was made");
    for attempt in 0..tries {
        if attempt > 0 {
            tokio::time::sleep(gap).await;
        }
        last_reason = match http.get(&target).timeout(LIVE_CALL_TIMEOUT).send().await {
            Err(e) => e.without_url().to_string(),
            Ok(resp) if !resp.status().is_success() => format!("HTTP {}", resp.status().as_u16()),
            Ok(resp) => match resp.text().await {
                Err(e) => e.without_url().to_string(),
                Ok(text) => match serde_json::from_str::<Value>(&text) {
                    Ok(val) => match expected_issuer {
                        Some(want) if val["issuer"].as_str() != Some(want) => {
                            String::from("another server answered at that address")
                        }
                        _ => return Ok(val),
                    },
                    Err(_) => String::from("response was not valid JSON"),
                },
            },
        };
    }
    Err(last_reason)
}

/// Cloudflare v4 API client holding a bearer token in memory (`base` overrides [`API`] in tests).
pub struct Api<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    pub bearer: &'a str,
    pub retry: RetryPolicy,
}

impl<'a> Api<'a> {
    /// Creates a client targeting [`API`] with the default [`RetryPolicy`].
    pub fn new(http: &'a reqwest::Client, bearer: &'a str) -> Self {
        Self::with_base(http, API, bearer)
    }

    /// Creates a client targeting `base` with the default [`RetryPolicy`].
    pub fn with_base(http: &'a reqwest::Client, base: &'a str, bearer: &'a str) -> Self {
        Self { http, base: base.trim_end_matches('/'), bearer, retry: RetryPolicy::default() }
    }

    fn clean_text(&self, raw: &str, extra_secret: Option<&str>) -> String {
        let scrubbed = scrub(raw, self.bearer);
        extra_secret.map_or(scrubbed.clone(), |s| scrub(&scrubbed, s))
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<(String, Vec<u8>)>,
        extra_secret: Option<&str>,
    ) -> Result<(u16, Option<Value>), DeployError> {
        let url = format!("{}{path}", self.base);
        for attempt in 0..=self.retry.max_retries {
            let mut req = self.http.request(method.clone(), &url).bearer_auth(self.bearer);
            if let Some((ref content_type, ref bytes)) = body {
                req = req.header("content-type", content_type).body(bytes.clone());
            }
            let resp = req.send().await.map_err(|e| {
                DeployError::Network(self.clean_text(&e.without_url().to_string(), extra_secret))
            })?;
            let status = resp.status().as_u16();
            if status == 429 && attempt < self.retry.max_retries {
                let wait = retry_delay(
                    resp.headers().get("retry-after").and_then(|v| v.to_str().ok()),
                    self.retry,
                );
                tokio::time::sleep(wait).await;
                continue;
            }
            let text = resp.text().await.map_err(|e| {
                DeployError::Network(self.clean_text(&e.without_url().to_string(), extra_secret))
            })?;
            let parsed = serde_json::from_str::<Value>(&text).ok();
            if status == 429 {
                let words = parsed
                    .as_ref()
                    .map(|a| self.extract_words(status, a, extra_secret))
                    .unwrap_or_else(|| String::from("Cloudflare rate limit (HTTP 429)"));
                return Err(DeployError::RateLimited(words));
            }
            return Ok((status, parsed));
        }
        Err(DeployError::RateLimited(String::from("Cloudflare rate limit (HTTP 429)")))
    }

    fn extract_words(&self, status: u16, answer: &Value, extra_secret: Option<&str>) -> String {
        let joined = api_errors(answer)
            .iter()
            .filter_map(|e| e["message"].as_str())
            .collect::<Vec<_>>()
            .join("; ");
        let raw = if joined.is_empty() { format!("HTTP {status}") } else { joined };
        self.clean_text(&raw, extra_secret)
    }

    fn refusal(&self, status: u16, answer: &Value, extra_secret: Option<&str>) -> DeployError {
        let errs = api_errors(answer);
        let words = self.extract_words(status, answer, extra_secret);
        if status == 402 || has_code(errs, &PLAN_LIMITS) {
            DeployError::PlanLimit(words)
        } else if status == 401 {
            DeployError::Expired
        } else if status == 403 || has_code(errs, &[NOT_ENTITLED]) {
            DeployError::NoAccess
        } else if status >= 500 {
            DeployError::Network(words)
        } else {
            DeployError::Refused(words)
        }
    }

    fn decode_result(
        &self,
        status: u16,
        answer: Option<Value>,
        extra_secret: Option<&str>,
    ) -> Result<Value, DeployError> {
        let Some(answer) = answer else {
            return Err(DeployError::Network(format!(
                "Cloudflare returned unreadable JSON (HTTP {status})"
            )));
        };
        if (200..300).contains(&status) && answer["success"] == true {
            return Ok(answer.get("result").cloned().unwrap_or(Value::Null));
        }
        Err(self.refusal(status, &answer, extra_secret))
    }

    async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<(String, Vec<u8>)>,
        extra_secret: Option<&str>,
    ) -> Result<Value, DeployError> {
        let (status, answer) = self.send(method, path, body, extra_secret).await?;
        self.decode_result(status, answer, extra_secret)
    }

    async fn find(&self, method: Method, path: &str) -> Result<Option<Value>, DeployError> {
        let (status, answer) = self.send(method, path, None, None).await?;
        let is_routing_error =
            |a: &Value| a["success"] != true && has_code(api_errors(a), &[ROUTING_ERROR]);
        if status == 404 && !answer.as_ref().is_some_and(is_routing_error) {
            return Ok(None);
        }
        let is_not_found = |a: &Value| {
            let errors = api_errors(a);
            a["success"] != true
                && has_code(errors, &[NOT_FOUND])
                && !has_code(errors, &[ROUTING_ERROR, NOT_ENTITLED])
        };
        if matches!(status, 200 | 400) && answer.as_ref().is_some_and(is_not_found) {
            return Ok(None);
        }
        self.decode_result(status, answer, None).map(Some)
    }

    /// Lists Cloudflare accounts reachable by this token, paging cleanly up to 1,000 accounts.
    pub async fn accounts(&self) -> Result<Vec<Account>, DeployError> {
        let mut accounts = Vec::new();
        for page in 1..=MAX_ACCOUNT_PAGES {
            let (status, answer) = self
                .send(Method::GET, &format!("/accounts?per_page=50&page={page}"), None, None)
                .await?;
            let total_pages =
                answer.as_ref().and_then(|a| a["result_info"]["total_pages"].as_u64());
            let page_value = self.decode_result(status, answer, None)?;
            let batch: Vec<Account> = serde_json::from_value(page_value)
                .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))?;
            let is_last = total_pages.map_or(batch.len() < 50, |total| page >= total);
            accounts.extend(batch);
            if is_last {
                break;
            }
        }
        if accounts.is_empty() {
            return Err(DeployError::NoAccount);
        }
        Ok(accounts)
    }

    /// Reads the `workers.dev` subdomain configured for `account_id`.
    pub async fn workers_subdomain(&self, account_id: &str) -> Result<String, DeployError> {
        let acct = validate_account_id(account_id)?;
        let Some(res) =
            self.find(Method::GET, &format!("/accounts/{acct}/workers/subdomain")).await?
        else {
            return Err(DeployError::NoSubdomain);
        };
        match res.get("subdomain") {
            Some(Value::String(name)) if !name.is_empty() => Ok(name.clone()),
            Some(Value::String(_) | Value::Null) => Err(DeployError::NoSubdomain),
            _ => {
                Err(DeployError::Network(String::from("Unreadable workers.dev subdomain payload")))
            }
        }
    }

    /// Resolves an account ID by matching `subdomain` if supplied, or taking the sole account.
    pub async fn account_for_subdomain(
        &self,
        subdomain: Option<&str>,
    ) -> Result<String, DeployError> {
        let accounts = self.accounts().await?;
        if let Some(want) = subdomain.map(str::trim).filter(|s| !s.is_empty()) {
            for acc in accounts {
                if let Ok(sub) = self.workers_subdomain(&acc.id).await
                    && sub.eq_ignore_ascii_case(want)
                {
                    return Ok(acc.id);
                }
            }
            return Err(DeployError::Local(String::from(
                "No Cloudflare account matched that workers.dev subdomain",
            )));
        }
        if accounts.len() == 1 {
            return Ok(accounts.into_iter().next().expect("single account").id);
        }
        Err(DeployError::Local(String::from(
            "Multiple Cloudflare accounts found; specify a workers.dev subdomain",
        )))
    }

    /// Lists deployed Worker scripts on `account_id`.
    pub async fn list_scripts(&self, account_id: &str) -> Result<Vec<WorkerScript>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let res = self
            .call(Method::GET, &format!("/accounts/{acct}/workers/scripts"), None, None)
            .await?;
        serde_json::from_value(res)
            .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Returns the existing `secret_text` binding names on `script`, or `Ok(None)` if absent.
    pub async fn script_secret_names(
        &self,
        account_id: &str,
        script: &str,
    ) -> Result<Option<Vec<String>>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let script = validate_script_name(script)?;
        let Some(res) = self
            .find(Method::GET, &format!("/accounts/{acct}/workers/scripts/{script}/settings"))
            .await?
        else {
            return Ok(None);
        };
        let names = res
            .get("bindings")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter(|item| item.get("type").and_then(Value::as_str) == Some("secret_text"))
                    .filter_map(|item| item.get("name").and_then(Value::as_str))
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        Ok(Some(names))
    }

    /// Returns whether `script` already exists on `account_id` via its JSON settings endpoint.
    pub async fn script_exists(&self, account_id: &str, script: &str) -> Result<bool, DeployError> {
        self.script_secret_names(account_id, script).await.map(|found| found.is_some())
    }

    /// Uploads a multipart Worker bundle body to `script` on `account_id`.
    pub async fn upload_script(
        &self,
        account_id: &str,
        script: &str,
        content_type: &str,
        body: Vec<u8>,
    ) -> Result<Value, DeployError> {
        let acct = validate_account_id(account_id)?;
        let script = validate_script_name(script)?;
        self.call(
            Method::PUT,
            &format!("/accounts/{acct}/workers/scripts/{script}"),
            Some((content_type.to_owned(), body)),
            None,
        )
        .await
    }

    /// Enables the `workers.dev` route for `script` and returns its live HTTPS origin.
    pub async fn enable_subdomain(
        &self,
        account_id: &str,
        script: &str,
    ) -> Result<String, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        let subdomain = self.workers_subdomain(acct).await?;
        let body = json_body(&json!({ "enabled": true, "previews_enabled": false }))?;
        self.call(
            Method::POST,
            &format!("/accounts/{acct}/workers/scripts/{clean_script}/subdomain"),
            Some(body),
            None,
        )
        .await?;
        worker_url(&clean_script, &subdomain)
    }

    /// Deletes `script` with `force=true`. Returns `true` if deleted, or `false` only when
    /// Cloudflare confirms absence with structured error code `10007`.
    pub async fn remove_script(&self, account_id: &str, script: &str) -> Result<bool, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        let (status, answer) = self
            .send(
                Method::DELETE,
                &format!("/accounts/{acct}/workers/scripts/{clean_script}?force=true"),
                None,
                None,
            )
            .await?;
        let is_not_found = |a: &Value| {
            let errors = api_errors(a);
            a["success"] != true
                && has_code(errors, &[NOT_FOUND])
                && !has_code(errors, &[ROUTING_ERROR, NOT_ENTITLED])
        };
        if matches!(status, 200 | 400 | 404) && answer.as_ref().is_some_and(is_not_found) {
            return Ok(false);
        }
        self.decode_result(status, answer, None).map(|_| true)
    }

    /// Reads the existing D1 database ID bound as `binding_name` on `script`, if present.
    pub async fn script_d1_binding_id(
        &self,
        account_id: &str,
        script: &str,
        binding_name: &str,
    ) -> Result<Option<String>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        let binding = validate_sql_identifier(binding_name)?;
        let Some(res) = self
            .find(Method::GET, &format!("/accounts/{acct}/workers/scripts/{clean_script}/settings"))
            .await?
        else {
            return Ok(None);
        };
        let found = res
            .get("bindings")
            .and_then(Value::as_array)
            .and_then(|items| {
                items.iter().find(|item| {
                    item.get("name").and_then(Value::as_str) == Some(binding)
                        && item.get("type").and_then(Value::as_str) == Some("d1")
                })
            })
            .and_then(|entry| {
                entry.get("id").or_else(|| entry.get("database_id")).and_then(Value::as_str)
            })
            .map(ToOwned::to_owned);
        Ok(found)
    }

    /// Sets one `secret_text` binding on `script`, scrubbing `value` from any error returned.
    pub async fn set_secret(
        &self,
        account_id: &str,
        script: &str,
        name: &str,
        value: &str,
    ) -> Result<(), DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        let clean_name = validate_secret_name(name)?;
        if value.trim().is_empty() {
            return Err(DeployError::Local(format!(
                "Secret value for {clean_name} cannot be empty"
            )));
        }
        let body = secret_body(clean_name, value)?;
        self.call(
            Method::PUT,
            &format!("/accounts/{acct}/workers/scripts/{clean_script}/secrets"),
            Some(body),
            Some(value),
        )
        .await
        .map(|_| ())
    }

    /// Applies multiple non-empty `(name, value)` secrets sequentially and returns applied names.
    pub async fn set_secrets(
        &self,
        account_id: &str,
        script: &str,
        secrets: &[(&str, &str)],
    ) -> Result<Vec<String>, DeployError> {
        let mut applied = Vec::new();
        for &(name, value) in secrets {
            if name.trim().is_empty() || value.trim().is_empty() {
                continue;
            }
            self.set_secret(account_id, script, name, value).await?;
            applied.push(name.trim().to_owned());
        }
        Ok(applied)
    }

    /// Deletes one `secret_text` binding by `name`. Returns `false` if already absent.
    pub async fn delete_secret(
        &self,
        account_id: &str,
        script: &str,
        name: &str,
    ) -> Result<bool, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        let clean_name = validate_secret_name(name)?;
        self.find(
            Method::DELETE,
            &format!("/accounts/{acct}/workers/scripts/{clean_script}/secrets/{clean_name}"),
        )
        .await
        .map(|found| found.is_some())
    }

    /// Lists D1 databases on `account_id`, paging across all result pages.
    pub async fn list_d1_databases(
        &self,
        account_id: &str,
    ) -> Result<Vec<D1Database>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let mut dbs = Vec::new();
        for page in 1..=MAX_ACCOUNT_PAGES {
            let (status, answer) = self
                .send(
                    Method::GET,
                    &format!("/accounts/{acct}/d1/database?per_page=50&page={page}"),
                    None,
                    None,
                )
                .await?;
            let total_pages =
                answer.as_ref().and_then(|a| a["result_info"]["total_pages"].as_u64());
            let page_value = self.decode_result(status, answer, None)?;
            let batch: Vec<D1Database> = serde_json::from_value(page_value)
                .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))?;
            let is_last = total_pages.map_or(batch.len() < 50, |total| page >= total);
            dbs.extend(batch);
            if is_last {
                break;
            }
        }
        Ok(dbs)
    }

    async fn find_d1_by_name(
        &self,
        acct: &str,
        clean_name: &str,
    ) -> Result<Option<D1Database>, DeployError> {
        let path = format!("/accounts/{acct}/d1/database?name={clean_name}&per_page=50");
        let res = self.call(Method::GET, &path, None, None).await?;
        let dbs: Vec<D1Database> = serde_json::from_value(res)
            .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))?;
        if let Some(found) = dbs.into_iter().find(|d| d.name == clean_name) {
            return Ok(Some(found));
        }
        let all = self.list_d1_databases(acct).await?;
        Ok(all.into_iter().find(|d| d.name == clean_name))
    }

    /// Looks up a D1 database by name without creating one.
    pub async fn find_d1(
        &self,
        account_id: &str,
        db_name: &str,
    ) -> Result<Option<D1Database>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_name = validate_d1_name(db_name)?;
        self.find_d1_by_name(acct, &clean_name).await
    }

    /// Returns the D1 database named `db_name`, creating it if missing.
    pub async fn ensure_d1_database(
        &self,
        account_id: &str,
        db_name: &str,
    ) -> Result<D1Database, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_name = validate_d1_name(db_name)?;
        if let Some(found) = self.find_d1_by_name(acct, &clean_name).await? {
            return Ok(found);
        }
        let body = json_body(&json!({ "name": clean_name }))?;
        match self
            .call(Method::POST, &format!("/accounts/{acct}/d1/database"), Some(body), None)
            .await
        {
            Ok(val) => serde_json::from_value(val)
                .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None))),
            Err(DeployError::Refused(msg))
                if msg.to_ascii_lowercase().contains("already exists") =>
            {
                self.find_d1_by_name(acct, &clean_name).await?.ok_or(DeployError::Refused(msg))
            }
            Err(err) => Err(err),
        }
    }

    /// Executes a SQL statement against D1 and returns result rows of the first statement.
    pub async fn query_d1(
        &self,
        account_id: &str,
        database_id: &str,
        sql: &str,
        params: &[Value],
    ) -> Result<Vec<Value>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let db = validate_d1_database_id(database_id)?;
        if sql.trim().is_empty() {
            return Err(DeployError::Local(String::from("D1 SQL statement cannot be empty")));
        }
        let payload = if params.is_empty() {
            json!({ "sql": sql })
        } else {
            json!({ "sql": sql, "params": params })
        };
        let body = json_body(&payload)?;
        let res = self
            .call(
                Method::POST,
                &format!("/accounts/{acct}/d1/database/{db}/query"),
                Some(body),
                None,
            )
            .await?;
        let rows = res
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(|first| first.get("results"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(rows)
    }

    /// Checks whether `table_name` exists in the D1 database.
    pub async fn has_d1_table(
        &self,
        account_id: &str,
        database_id: &str,
        table_name: &str,
    ) -> Result<bool, DeployError> {
        let table = validate_sql_identifier(table_name)?;
        let rows = self
            .query_d1(
                account_id,
                database_id,
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
                &[Value::String(table.to_owned())],
            )
            .await?;
        Ok(!rows.is_empty())
    }

    /// Executes a transactional D1 batch of SQL statements (`{"batch": [...]}`).
    pub async fn query_d1_batch(
        &self,
        account_id: &str,
        database_id: &str,
        statements: &[Value],
    ) -> Result<Vec<Value>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let db = validate_d1_database_id(database_id)?;
        if statements.is_empty() {
            return Err(DeployError::Local(String::from("D1 batch cannot be empty")));
        }
        let body = json_body(&json!({ "batch": statements }))?;
        let res = self
            .call(
                Method::POST,
                &format!("/accounts/{acct}/d1/database/{db}/query"),
                Some(body),
                None,
            )
            .await?;
        let items = res.as_array().cloned().unwrap_or_default();
        for item in &items {
            if item.get("success").and_then(Value::as_bool) == Some(false) {
                let err = item["error"].as_str().unwrap_or("D1 batch statement failed");
                return Err(DeployError::Refused(self.clean_text(err, None)));
            }
        }
        Ok(items)
    }

    /// Applies ordered migrations transactionally using Wrangler's `d1_migrations` ledger table
    /// (`{"batch": [migration_sql, ledger_insert]}`) so partial writes cannot replay on retry.
    pub async fn apply_d1_migrations(
        &self,
        account_id: &str,
        database_id: &str,
        migrations: &[D1Migration],
    ) -> Result<Vec<String>, DeployError> {
        self.query_d1(
            account_id,
            database_id,
            "CREATE TABLE IF NOT EXISTS d1_migrations (\
             id INTEGER PRIMARY KEY AUTOINCREMENT, \
             name TEXT UNIQUE, \
             applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
            &[],
        )
        .await?;
        let existing_rows = self
            .query_d1(
                account_id,
                database_id,
                "SELECT name FROM d1_migrations ORDER BY id ASC",
                &[],
            )
            .await?;
        let applied: Vec<String> = existing_rows
            .iter()
            .filter_map(|row| row.get("name").and_then(Value::as_str).map(ToOwned::to_owned))
            .collect();
        let mut newly_applied = Vec::new();
        for migration in migrations {
            let name = migration.name.trim();
            if name.is_empty()
                || applied.iter().any(|done| done == name)
                || newly_applied.iter().any(|done| done == name)
            {
                continue;
            }
            if migration.sql.trim().is_empty() {
                return Err(DeployError::Local(format!("D1 migration {name} has empty SQL")));
            }
            let batch = [
                json!({ "sql": migration.sql }),
                json!({
                    "sql": "INSERT INTO d1_migrations (name) VALUES (?)",
                    "params": [name]
                }),
            ];
            self.query_d1_batch(account_id, database_id, &batch).await?;
            newly_applied.push(name.to_owned());
        }
        Ok(newly_applied)
    }

    /// Ensures R2 bucket `bucket_name` exists, creating it if missing.
    pub async fn ensure_r2_bucket(
        &self,
        account_id: &str,
        bucket_name: &str,
    ) -> Result<String, DeployError> {
        let acct = validate_account_id(account_id)?;
        let bucket = validate_r2_bucket_name(bucket_name)?;
        if self.find(Method::GET, &format!("/accounts/{acct}/r2/buckets/{bucket}")).await?.is_none()
        {
            let body = json_body(&json!({ "name": bucket }))?;
            self.call(Method::POST, &format!("/accounts/{acct}/r2/buckets"), Some(body), None)
                .await?;
        }
        Ok(bucket)
    }

    /// Lists Workers KV namespaces on `account_id`, paging up to `MAX_ACCOUNT_PAGES`.
    pub async fn list_kv_namespaces(
        &self,
        account_id: &str,
    ) -> Result<Vec<KvNamespace>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let mut out = Vec::new();
        for page in 1..=MAX_ACCOUNT_PAGES {
            let (status, answer) = self
                .send(
                    Method::GET,
                    &format!("/accounts/{acct}/storage/kv/namespaces?per_page=100&page={page}"),
                    None,
                    None,
                )
                .await?;
            let total_pages =
                answer.as_ref().and_then(|a| a["result_info"]["total_pages"].as_u64());
            let page_value = self.decode_result(status, answer, None)?;
            let batch: Vec<KvNamespace> = serde_json::from_value(page_value)
                .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))?;
            let is_last = total_pages.map_or(batch.len() < 100, |total| page >= total);
            out.extend(batch);
            if is_last {
                break;
            }
        }
        Ok(out)
    }

    /// Looks up a Workers KV namespace by exact title without creating one.
    pub async fn find_kv_namespace(
        &self,
        account_id: &str,
        title: &str,
    ) -> Result<Option<KvNamespace>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_title = validate_kv_namespace_title(title)?;
        let all = self.list_kv_namespaces(acct).await?;
        Ok(all.into_iter().find(|ns| ns.title == clean_title))
    }

    /// Returns the Workers KV namespace named `title`, creating it if missing.
    /// Recovers idempotently from HTTP 400 code `10014` or `"already exists"` races.
    pub async fn ensure_kv_namespace(
        &self,
        account_id: &str,
        title: &str,
    ) -> Result<KvNamespace, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_title = validate_kv_namespace_title(title)?;
        if let Some(found) = self.find_kv_namespace(acct, &clean_title).await? {
            return Ok(found);
        }
        let body = json_body(&json!({ "title": clean_title }))?;
        let (status, answer) = self
            .send(
                Method::POST,
                &format!("/accounts/{acct}/storage/kv/namespaces"),
                Some(body),
                None,
            )
            .await?;
        let is_already_exists = |a: &Value| {
            let errs = api_errors(a);
            has_code(errs, &[KV_ALREADY_EXISTS])
                || errs
                    .iter()
                    .filter_map(|e| e["message"].as_str())
                    .any(|m| m.to_ascii_lowercase().contains("already exists"))
        };
        if matches!(status, 400 | 409) && answer.as_ref().is_some_and(is_already_exists) {
            return self.find_kv_namespace(acct, &clean_title).await?.ok_or_else(|| {
                DeployError::Refused(String::from(
                    "KV namespace already exists but could not be listed",
                ))
            });
        }
        let val = self.decode_result(status, answer, None)?;
        serde_json::from_value(val)
            .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Finds the most specific Cloudflare zone owned by `account_id` matching `hostname`.
    pub async fn find_zone_for_hostname(
        &self,
        account_id: &str,
        hostname: &str,
    ) -> Result<Option<Zone>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_host = validate_hostname(hostname)?;
        let labels: Vec<&str> = clean_host.split('.').collect();
        for start in 0..=labels.len().saturating_sub(2) {
            let candidate = labels[start..].join(".");
            let path = format!("/zones?name={candidate}&account.id={acct}&per_page=10");
            let res = self.call(Method::GET, &path, None, None).await?;
            let zones: Vec<Zone> = serde_json::from_value(res)
                .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))?;
            let matching: Vec<Zone> =
                zones.into_iter().filter(|z| z.name.eq_ignore_ascii_case(&candidate)).collect();
            if let Some(active) = matching.iter().find(|z| z.status.as_deref() == Some("active")) {
                return Ok(Some(active.clone()));
            }
            if let Some(found) = matching.into_iter().next() {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }

    /// Attaches a custom domain hostname to `script` via `PUT /accounts/{acct}/workers/domains`.
    /// Looks up `zone_id` automatically when omitted and defaults `environment` to `"production"`.
    pub async fn attach_custom_domain(
        &self,
        account_id: &str,
        script: &str,
        hostname: &str,
        zone_id: Option<&str>,
        environment: Option<&str>,
    ) -> Result<CustomDomain, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        let clean_host = validate_hostname(hostname)?;
        let resolved_env = match environment.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => validate_worker_environment(raw)?,
            None => String::from("production"),
        };
        let resolved_zone = match zone_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(z) => validate_zone_id(z)?.to_owned(),
            None => {
                self.find_zone_for_hostname(acct, &clean_host)
                    .await?
                    .ok_or_else(|| {
                        DeployError::Refused(format!(
                            "No Cloudflare zone matched custom domain {clean_host}"
                        ))
                    })?
                    .id
            }
        };
        let body = json_body(&json!({
            "hostname": clean_host,
            "service": clean_script,
            "zone_id": resolved_zone,
            "environment": resolved_env,
        }))?;
        let val = self
            .call(Method::PUT, &format!("/accounts/{acct}/workers/domains"), Some(body), None)
            .await?;
        serde_json::from_value(val)
            .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Lists Worker routes configured on `zone_id`.
    pub async fn list_worker_routes(&self, zone_id: &str) -> Result<Vec<WorkerRoute>, DeployError> {
        let zone = validate_zone_id(zone_id)?;
        let res =
            self.call(Method::GET, &format!("/zones/{zone}/workers/routes"), None, None).await?;
        serde_json::from_value(res)
            .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Ensures `pattern` routes to `script`, updating an existing route idempotently when needed.
    pub async fn ensure_worker_route(
        &self,
        account_id: &str,
        zone_id: Option<&str>,
        pattern: &str,
        script: &str,
    ) -> Result<WorkerRoute, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_pattern = validate_route_pattern(pattern)?;
        let clean_script = validate_script_name(script)?;
        let resolved_zone = match zone_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(z) => validate_zone_id(z)?.to_owned(),
            None => {
                let host = extract_route_hostname(&clean_pattern)?;
                self.find_zone_for_hostname(acct, &host)
                    .await?
                    .ok_or_else(|| {
                        DeployError::Refused(format!(
                            "No Cloudflare zone matched Worker route {clean_pattern}"
                        ))
                    })?
                    .id
            }
        };
        let existing = self.list_worker_routes(&resolved_zone).await?;
        let pattern_matches = |raw: &str| {
            validate_route_pattern(raw).map(|norm| norm == clean_pattern).unwrap_or(false)
        };
        if let Some(found) = existing.into_iter().find(|r| pattern_matches(&r.pattern)) {
            if found.script.as_deref() == Some(clean_script.as_str()) {
                return Ok(found);
            }
            let body = json_body(&json!({
                "pattern": clean_pattern,
                "script": clean_script,
            }))?;
            let val = self
                .call(
                    Method::PUT,
                    &format!("/zones/{resolved_zone}/workers/routes/{}", found.id),
                    Some(body),
                    None,
                )
                .await?;
            return serde_json::from_value(val)
                .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)));
        }
        let body = json_body(&json!({
            "pattern": clean_pattern,
            "script": clean_script,
        }))?;
        let val = self
            .call(Method::POST, &format!("/zones/{resolved_zone}/workers/routes"), Some(body), None)
            .await?;
        serde_json::from_value(val)
            .map_err(|e| DeployError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Publishes static assets using Cloudflare's direct-upload assets session API, returning the
    /// completion JWT to embed into the Worker upload metadata (`assets.jwt`).
    pub async fn upload_static_assets(
        &self,
        account_id: &str,
        script: &str,
        assets: &[StaticAsset<'_>],
    ) -> Result<Option<String>, DeployError> {
        let acct = validate_account_id(account_id)?;
        let clean_script = validate_script_name(script)?;
        if assets.is_empty() {
            return Ok(None);
        }
        let mut manifest = serde_json::Map::new();
        let mut by_hash = Vec::with_capacity(assets.len());
        for asset in assets {
            let path = if asset.path.starts_with('/') {
                asset.path.to_owned()
            } else {
                format!("/{}", asset.path)
            };
            let hash = asset_manifest_hash_hex(asset.content_type, asset.bytes);
            manifest.insert(path, json!({ "hash": hash, "size": asset.bytes.len() }));
            if !by_hash.iter().any(|(h, _, _)| h == &hash) {
                by_hash.push((hash, asset.content_type, asset.bytes));
            }
        }
        let session_body = json_body(&json!({ "manifest": Value::Object(manifest) }))?;
        let session = self
            .call(
                Method::POST,
                &format!("/accounts/{acct}/workers/scripts/{clean_script}/assets-upload-session"),
                Some(session_body),
                None,
            )
            .await?;
        let Some(buckets) = session["buckets"].as_array().filter(|b| !b.is_empty()) else {
            return Ok(session["jwt"].as_str().filter(|s| !s.is_empty()).map(ToOwned::to_owned));
        };
        let mut active_jwt = session["jwt"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| DeployError::Refused(String::from("Asset upload session missing JWT")))?
            .to_owned();
        let mut completion_jwt = None;
        for bucket in buckets {
            let Some(hashes) = bucket.as_array().filter(|h| !h.is_empty()) else {
                continue;
            };
            let mut parts = Vec::new();
            for item in hashes {
                let Some(wanted) = item.as_str() else { continue };
                let Some((hash, ct, raw)) = by_hash.iter().find(|(h, _, _)| h == wanted) else {
                    return Err(DeployError::Refused(String::from(
                        "Cloudflare requested an unknown static asset hash",
                    )));
                };
                parts.push((hash.as_str(), *ct, *raw));
            }
            let form = build_asset_upload_multipart(&parts)?;
            let mut asset_api = Api::with_base(self.http, self.base, &active_jwt);
            asset_api.retry = self.retry;
            let upload = asset_api
                .call(
                    Method::POST,
                    &format!("/accounts/{acct}/workers/assets/upload?base64=true"),
                    Some(form),
                    None,
                )
                .await?;
            if let Some(next_jwt) = upload["jwt"].as_str().filter(|s| !s.is_empty()) {
                active_jwt = next_jwt.to_owned();
                completion_jwt = Some(active_jwt.clone());
            }
        }
        let done = completion_jwt.ok_or_else(|| {
            DeployError::Refused(String::from("Asset upload finished without completion JWT"))
        })?;
        Ok(Some(done))
    }

    /// Reads current account usage and refuses if deploying adds a Worker, D1 DB, or cron trigger
    /// past Cloudflare Workers Free limits (`100` Workers, `10` D1 databases, `5` Cron triggers).
    /// Hitting `5/5` cron triggers emits a saturation warning recommending SQLite Durable Object
    /// `alarm()` migration; exceeding `5` returns [`DeployError::PlanLimit`] with the same
    /// guidance. Non-Workers read permissions degrade gracefully into `warnings`.
    pub async fn check_free_plan_limits(
        &self,
        account_id: &str,
        adding_worker: bool,
        adding_d1: bool,
        adding_crons: usize,
    ) -> Result<FreePlanCheck, DeployError> {
        self.check_free_plan_limits_multi(
            account_id,
            usize::from(adding_worker),
            usize::from(adding_d1),
            adding_crons,
        )
        .await
    }

    /// Reads current account usage and refuses if deploying multiple Workers, D1 databases, or cron
    /// triggers exceeds Cloudflare Workers Free limits (`100` Workers, `10` D1 databases, `5` Cron
    /// triggers).
    pub async fn check_free_plan_limits_multi(
        &self,
        account_id: &str,
        adding_workers: usize,
        adding_d1: usize,
        adding_crons: usize,
    ) -> Result<FreePlanCheck, DeployError> {
        let acct = validate_account_id(account_id)?;
        let mut warnings = Vec::new();
        let scripts = self.list_scripts(acct).await?;
        let workers = scripts.len();
        if adding_workers > 0 && workers.saturating_add(adding_workers) > FREE_WORKERS_LIMIT {
            return Err(DeployError::PlanLimit(if adding_workers == 1 {
                format!("Account already uses {workers} of {FREE_WORKERS_LIMIT} free Workers")
            } else {
                format!(
                    "Account uses {workers} of {FREE_WORKERS_LIMIT} free Workers; adding {adding_workers} exceeds limit"
                )
            }));
        }

        let d1_databases = match self.list_d1_databases(acct).await {
            Ok(dbs) => {
                if adding_d1 > 0 && dbs.len().saturating_add(adding_d1) > FREE_D1_LIMIT {
                    return Err(DeployError::PlanLimit(if adding_d1 == 1 {
                        format!(
                            "Account already uses {} of {FREE_D1_LIMIT} free D1 databases",
                            dbs.len()
                        )
                    } else {
                        format!(
                            "Account uses {} of {FREE_D1_LIMIT} free D1 databases; adding {adding_d1} exceeds limit",
                            dbs.len()
                        )
                    }));
                }
                dbs.len()
            }
            Err(DeployError::NoAccess | DeployError::Expired) => {
                warnings
                    .push(String::from("Skipped D1 count check: token has no D1 read permission"));
                0
            }
            Err(err) => return Err(err),
        };

        let mut cron_triggers = 0usize;
        if adding_crons > 0 {
            let mut schedule_forbidden = false;
            for script in &scripts {
                let Ok(clean_script) = validate_script_name(&script.id) else {
                    continue;
                };
                match self
                    .find(
                        Method::GET,
                        &format!("/accounts/{acct}/workers/scripts/{clean_script}/schedules"),
                    )
                    .await
                {
                    Ok(Some(res)) => {
                        let count =
                            res.get("schedules").and_then(Value::as_array).map_or(0, Vec::len);
                        cron_triggers = cron_triggers.saturating_add(count);
                    }
                    Ok(None) => {}
                    Err(DeployError::NoAccess | DeployError::Expired) => {
                        schedule_forbidden = true;
                        break;
                    }
                    Err(err) => return Err(err),
                }
            }
            if schedule_forbidden {
                warnings.push(String::from(
                    "Skipped cron count check: token cannot read script schedules",
                ));
            } else {
                let projected = cron_triggers.saturating_add(adding_crons);
                if projected > FREE_CRONS_LIMIT {
                    return Err(DeployError::PlanLimit(format!(
                        "Cloudflare Workers Free cron limit reached ({cron_triggers}/{FREE_CRONS_LIMIT} used; deploying adds {adding_crons}, total {projected}/{FREE_CRONS_LIMIT}). Migrate scheduled work to SQLite Durable Object alarm() triggers to stay within the Free tier."
                    )));
                } else if projected == FREE_CRONS_LIMIT {
                    warnings.push(format!(
                        "Cloudflare Workers Free cron limit is saturated ({projected}/{FREE_CRONS_LIMIT} after adding {adding_crons} to {cron_triggers} existing). Any additional scheduled app or cron will block deployment; migrate scheduled work to SQLite Durable Object alarm() triggers."
                    ));
                }
            }
        }

        Ok(FreePlanCheck { usage: AccountUsage { workers, d1_databases, cron_triggers }, warnings })
    }
}

fn build_asset_upload_multipart(
    parts: &[(&str, &str, &[u8])],
) -> Result<(String, Vec<u8>), DeployError> {
    let boundary = random_boundary("CharacterKitAssets-")?;
    let mut body = Vec::new();
    for &(hash, mime, raw) in parts {
        let b64 = STANDARD.encode(raw);
        let head = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{hash}\"\r\nContent-Type: {mime}\r\n\r\n"
        );
        body.extend_from_slice(head.as_bytes());
        body.extend_from_slice(b64.as_bytes());
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok((format!("multipart/form-data; boundary={boundary}"), body))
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
        net::{TcpListener, TcpStream},
    };

    use super::*;

    const ACCOUNT: &str = "0123456789abcdef0123456789abcdef";
    const D1_UUID: &str = "11111111-2222-4333-8444-555555555555";
    const BEARER: &str = "cf-fictional-bearer-token";

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    #[derive(Debug, Clone)]
    struct Seen {
        method: String,
        target: String,
        auth: String,
        body: String,
    }

    #[derive(Debug, Clone)]
    struct MockReply {
        status: &'static str,
        headers: Vec<(&'static str, &'static str)>,
        body: String,
    }

    impl MockReply {
        fn json(status: &'static str, body: impl Into<String>) -> Self {
            Self { status, headers: Vec::new(), body: body.into() }
        }

        fn with_header(mut self, name: &'static str, value: &'static str) -> Self {
            self.headers.push((name, value));
            self
        }
    }

    async fn read_request(stream: &mut TcpStream) -> Seen {
        let (mut bytes, mut chunk) = (Vec::new(), [0u8; 8192]);
        loop {
            if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&bytes[..end]).into_owned();
                let header = |name: &str| {
                    head.lines()
                        .find_map(|l| {
                            l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case(name))
                        })
                        .map(|(_, v)| v.trim().to_owned())
                        .unwrap_or_default()
                };
                let len: usize = header("content-length").parse().unwrap_or(0);
                if bytes.len() >= end + 4 + len {
                    let mut first = head.lines().next().unwrap_or_default().split(' ');
                    let method = first.next().unwrap_or_default().to_owned();
                    let raw_target = first.next().unwrap_or_default();
                    let target =
                        raw_target.strip_prefix("/client/v4").unwrap_or(raw_target).to_owned();
                    return Seen {
                        method,
                        target,
                        auth: header("authorization"),
                        body: String::from_utf8_lossy(&bytes[end + 4..end + 4 + len]).into_owned(),
                    };
                }
            }
            let n = stream.read(&mut chunk).await.unwrap();
            if n == 0 {
                panic!("client disconnected before sending complete request");
            }
            bytes.extend_from_slice(&chunk[..n]);
        }
    }

    async fn mock_server(
        replies: Vec<MockReply>,
    ) -> (String, Arc<Mutex<Vec<Seen>>>, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let base = format!("http://{}/client/v4", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen);
        let queue = Arc::new(Mutex::new(VecDeque::from(replies)));
        let handle = tokio::spawn(async move {
            loop {
                let reply = queue.lock().unwrap().pop_front();
                let Some(reply) = reply else { break };
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_request(&mut sock).await;
                seen_clone.lock().unwrap().push(req);
                let mut hdr = format!(
                    "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                    reply.status,
                    reply.body.len()
                );
                for (k, v) in reply.headers {
                    hdr.push_str(&format!("{k}: {v}\r\n"));
                }
                hdr.push_str("\r\n");
                sock.write_all(hdr.as_bytes()).await.unwrap();
                sock.write_all(reply.body.as_bytes()).await.unwrap();
            }
        });
        (base, seen, handle)
    }

    fn fast_api<'a>(http: &'a reqwest::Client, base: &'a str) -> Api<'a> {
        let mut api = Api::with_base(http, base, BEARER);
        api.retry = RetryPolicy {
            max_retries: 2,
            default_delay: Duration::from_millis(1),
            max_delay: Duration::from_millis(5),
        };
        api
    }

    #[test]
    fn validators_accept_canonical_inputs_and_reject_injections() {
        assert_eq!(validate_account_id(&format!("  {ACCOUNT} ")).unwrap(), ACCOUNT);
        assert!(validate_account_id("short").is_err());
        assert!(validate_account_id("0123456789abcdef0123456789abcdeg").is_err());

        assert_eq!(validate_script_name("  My-Worker-1 ").unwrap(), "my-worker-1");
        for bad in ["", "-lead", "trail-", "under_score", "bad/path", &"a".repeat(64)] {
            assert!(validate_script_name(bad).is_err(), "{bad}");
        }

        assert_eq!(validate_subdomain("Sample-Sub").unwrap(), "sample-sub");
        assert!(validate_subdomain("bad.domain").is_err());
        assert_eq!(
            worker_url("My-Worker", "Co-Sub").unwrap(),
            "https://my-worker.co-sub.workers.dev"
        );

        assert_eq!(validate_d1_database_id(&format!(" {D1_UUID} ")).unwrap(), D1_UUID);
        assert!(validate_d1_database_id("not-a-uuid").is_err());

        assert_eq!(validate_d1_name("App_DB-1").unwrap(), "App_DB-1");
        assert!(validate_d1_name("-bad").is_err());
        assert!(validate_d1_name("bad/name").is_err());

        assert_eq!(validate_r2_bucket_name("App-Media").unwrap(), "app-media");
        assert!(validate_r2_bucket_name("ab").is_err());
        assert!(validate_r2_bucket_name("bad_bucket").is_err());

        assert_eq!(validate_sql_identifier("d1_migrations").unwrap(), "d1_migrations");
        assert!(validate_sql_identifier("1bad").is_err());
        assert!(validate_sql_identifier("users; DROP TABLE x").is_err());

        assert_eq!(validate_secret_name("APP_SECRET_1").unwrap(), "APP_SECRET_1");
        assert!(validate_secret_name("bad secret").is_err());
    }

    #[test]
    fn scrub_and_hash_behave_cleanly() {
        assert_eq!(scrub("failed bearer cf_secret_99", "cf_secret_99"), "failed bearer ...");
        assert_eq!(scrub("plain error", ""), "plain error");
        let h = asset_hash_hex(b"hello");
        assert_eq!(h.len(), 32);
        assert!(h.bytes().all(|b| b.is_ascii_hexdigit()));
    }

    #[test]
    fn accounts_pages_correctly_and_empty_returns_no_account() {
        run(async {
            let p1 = json!({
                "success": true,
                "result": [{"id": ACCOUNT, "name": "Page One"}],
                "result_info": {"page": 1, "total_pages": 2}
            });
            let p2 = json!({
                "success": true,
                "result": [{"id": "fedcba9876543210fedcba9876543210", "name": "Page Two"}],
                "result_info": {"page": 2, "total_pages": 2}
            });
            let (base, seen, handle) = mock_server(vec![
                MockReply::json("200 OK", p1.to_string()),
                MockReply::json("200 OK", p2.to_string()),
            ])
            .await;
            let http = reqwest::Client::new();
            let got = fast_api(&http, &base).accounts().await.unwrap();
            assert_eq!(got.len(), 2);
            assert_eq!(got[1].name, "Page Two");
            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[0].target, "/accounts?per_page=50&page=1");
            assert_eq!(reqs[1].target, "/accounts?per_page=50&page=2");
        });

        run(async {
            let empty = json!({"success": true, "result": [], "result_info": {"page": 1, "total_pages": 1}});
            let (base, _, handle) =
                mock_server(vec![MockReply::json("200 OK", empty.to_string())]).await;
            let http = reqwest::Client::new();
            assert_eq!(fast_api(&http, &base).accounts().await, Err(DeployError::NoAccount));
            handle.await.unwrap();
        });
    }

    #[test]
    fn error_codes_map_precisely_and_scrub_bearer_and_secret() {
        run(async {
            let replies = vec![
                MockReply::json(
                    "401 Unauthorized",
                    r#"{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}"#,
                ),
                MockReply::json(
                    "403 Forbidden",
                    r#"{"success":false,"errors":[{"code":9109,"message":"Forbidden"}]}"#,
                ),
                MockReply::json(
                    "400 Bad Request",
                    r#"{"success":false,"errors":[{"code":10015,"message":"Not entitled"}]}"#,
                ),
                MockReply::json(
                    "413 Payload Too Large",
                    r#"{"success":false,"errors":[{"code":10027,"message":"Worker too large"}]}"#,
                ),
                MockReply::json(
                    "500 Internal Server Error",
                    format!(
                        r#"{{"success":false,"errors":[{{"code":100,"message":"boom {BEARER}"}}]}}"#
                    ),
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":false,"errors":[{"code":10007,"message":"subdomain missing"}]}"#,
                ),
                MockReply::json(
                    "400 Bad Request",
                    format!(
                        r#"{{"success":false,"errors":[{{"code":1,"message":"bad val super-secret-xyz and {BEARER}"}}]}}"#
                    ),
                ),
            ];
            let (base, _, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert_eq!(api.list_scripts(ACCOUNT).await, Err(DeployError::Expired));
            assert_eq!(api.list_scripts(ACCOUNT).await, Err(DeployError::NoAccess));
            assert_eq!(api.list_scripts(ACCOUNT).await, Err(DeployError::NoAccess));
            assert!(matches!(api.list_scripts(ACCOUNT).await, Err(DeployError::PlanLimit(_))));
            let net_err = api.list_scripts(ACCOUNT).await.unwrap_err();
            assert!(matches!(net_err, DeployError::Network(ref m) if !m.contains(BEARER)));
            assert_eq!(api.workers_subdomain(ACCOUNT).await, Err(DeployError::NoSubdomain));
            let sec_err = api
                .set_secret(ACCOUNT, "sample", "APP_SECRET", "super-secret-xyz")
                .await
                .unwrap_err();
            assert!(
                matches!(sec_err, DeployError::Refused(ref m) if !m.contains("super-secret-xyz") && !m.contains(BEARER))
            );
            handle.await.unwrap();
        });
    }

    #[test]
    fn rate_limit_429_retries_then_returns_rate_limited_when_exhausted() {
        run(async {
            let replies = vec![
                MockReply::json(
                    "429 Too Many Requests",
                    r#"{"success":false,"errors":[{"message":"Slow down"}]}"#,
                )
                .with_header("Retry-After", "0"),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "429 Too Many Requests",
                    r#"{"success":false,"errors":[{"message":"Still busy"}]}"#,
                )
                .with_header("Retry-After", "0"),
                MockReply::json(
                    "429 Too Many Requests",
                    r#"{"success":false,"errors":[{"message":"Still busy"}]}"#,
                )
                .with_header("Retry-After", "0"),
                MockReply::json(
                    "429 Too Many Requests",
                    r#"{"success":false,"errors":[{"message":"Still busy"}]}"#,
                )
                .with_header("Retry-After", "0"),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert_eq!(api.list_scripts(ACCOUNT).await.unwrap(), Vec::new());
            assert_eq!(
                api.list_scripts(ACCOUNT).await,
                Err(DeployError::RateLimited(String::from("Still busy")))
            );
            assert_eq!(seen.lock().unwrap().len(), 5);
            handle.await.unwrap();
        });
    }

    #[test]
    fn worker_lifecycle_secrets_and_d1_binding_work_against_mock() {
        run(async {
            let settings = json!({"success":true,"result":{"bindings":[{"type":"d1","name":"DB","id":D1_UUID}]}});
            let replies = vec![
                MockReply::json("200 OK", settings.to_string()),
                MockReply::json("200 OK", r#"{"success":true,"result":{"id":"app"}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"subdomain":"co-demo"}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"enabled":true}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json("404 Not Found", r#"{"success":false,"errors":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert_eq!(
                api.script_d1_binding_id(ACCOUNT, "demo", "DB").await.unwrap(),
                Some(D1_UUID.to_owned())
            );
            api.upload_script(ACCOUNT, "demo", "multipart/form-data; boundary=x", b"body".to_vec())
                .await
                .unwrap();
            assert_eq!(
                api.enable_subdomain(ACCOUNT, "demo").await.unwrap(),
                "https://demo.co-demo.workers.dev"
            );
            let applied = api
                .set_secrets(ACCOUNT, "demo", &[("APP_SECRET", "s1"), ("EMPTY", "  ")])
                .await
                .unwrap();
            assert_eq!(applied, vec!["APP_SECRET"]);
            assert!(!api.delete_secret(ACCOUNT, "demo", "APP_SECRET").await.unwrap());
            assert!(api.remove_script(ACCOUNT, "demo").await.unwrap());
            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[1].method, "PUT");
            assert_eq!(
                reqs[6].target,
                format!("/accounts/{ACCOUNT}/workers/scripts/demo?force=true")
            );
        });
    }

    #[test]
    fn script_exists_and_routing_error_checks() {
        run(async {
            let replies = vec![
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":7003,"message":"Could not route"}]}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"not found"}]}"#,
                ),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert!(api.list_d1_databases(ACCOUNT).await.unwrap().is_empty());
            assert!(matches!(api.workers_subdomain(ACCOUNT).await, Err(DeployError::Refused(_))));
            assert!(api.script_exists(ACCOUNT, "demo").await.unwrap());
            assert!(!api.script_exists(ACCOUNT, "missing").await.unwrap());
            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(
                reqs[2].target,
                format!("/accounts/{ACCOUNT}/workers/scripts/demo/settings")
            );
            assert_eq!(
                reqs[3].target,
                format!("/accounts/{ACCOUNT}/workers/scripts/missing/settings")
            );
        });
    }

    #[test]
    fn d1_ensure_and_transactional_migrations_work_and_roll_back_on_error() {
        run(async {
            let replies = vec![
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":{{"uuid":"{D1_UUID}","name":"app_db"}}}}"#
                    ),
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"results":[{"name":"d1_migrations"}]}]}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":[{"results":[]}]}"#),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"results":[{"name":"0001_init.sql"}]}]}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"success":true},{"success":true}]}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":[{"results":[]}]}"#),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"results":[{"name":"0001_init.sql"}]}]}"#,
                ),
                MockReply::json(
                    "500 Internal Server Error",
                    r#"{"success":false,"errors":[{"code":1,"message":"batch failed"}]}"#,
                ),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            let db = api.ensure_d1_database(ACCOUNT, "app_db").await.unwrap();
            assert_eq!(db.uuid, D1_UUID);
            assert!(api.has_d1_table(ACCOUNT, &db.uuid, "d1_migrations").await.unwrap());
            let ran = api
                .apply_d1_migrations(
                    ACCOUNT,
                    &db.uuid,
                    &[
                        D1Migration {
                            name: String::from("0001_init.sql"),
                            sql: String::from("SELECT 1;"),
                        },
                        D1Migration {
                            name: String::from("0002_items.sql"),
                            sql: String::from("CREATE TABLE items (id INT);"),
                        },
                        D1Migration {
                            name: String::from("0002_items.sql"),
                            sql: String::from("CREATE TABLE items (id INT);"),
                        },
                    ],
                )
                .await
                .unwrap();
            assert_eq!(ran, vec!["0002_items.sql"]);

            let fail_res = api
                .apply_d1_migrations(
                    ACCOUNT,
                    &db.uuid,
                    &[D1Migration {
                        name: String::from("0003_fail.sql"),
                        sql: String::from("CREATE TABLE fail (id INT);"),
                    }],
                )
                .await;
            assert!(matches!(fail_res, Err(DeployError::Network(_))));

            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            let batch_body = &reqs[6].body;
            assert!(batch_body.contains("\"batch\""));
            assert!(batch_body.contains("CREATE TABLE items"));
            assert!(batch_body.contains("0002_items.sql"));
        });
    }

    #[test]
    fn r2_and_static_assets_distinguish_mime_types_for_identical_bytes() {
        run(async {
            let body_bytes = b"body { color: #000; }";
            let txt_hash = asset_manifest_hash_hex("text/plain", body_bytes);
            let css_hash = asset_manifest_hash_hex("text/css", body_bytes);
            assert_ne!(txt_hash, css_hash);
            let session = json!({
                "success": true,
                "result": { "jwt": "sess_jwt", "buckets": [[txt_hash, css_hash]] }
            });
            let replies = vec![
                MockReply::json("404 Not Found", r#"{"success":false,"errors":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"name":"media"}}"#),
                MockReply::json("200 OK", session.to_string()),
                MockReply::json("200 OK", r#"{"success":true,"result":{"jwt":"final_jwt"}}"#),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert_eq!(api.ensure_r2_bucket(ACCOUNT, "Media").await.unwrap(), "media");
            let jwt = api
                .upload_static_assets(
                    ACCOUNT,
                    "demo",
                    &[
                        StaticAsset {
                            path: "/a.txt",
                            content_type: "text/plain",
                            bytes: body_bytes,
                        },
                        StaticAsset { path: "/a.css", content_type: "text/css", bytes: body_bytes },
                    ],
                )
                .await
                .unwrap();
            assert_eq!(jwt.as_deref(), Some("final_jwt"));
            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[3].auth, "Bearer sess_jwt");
            assert!(reqs[3].body.contains(&format!("name=\"{txt_hash}\"")));
            assert!(reqs[3].body.contains("Content-Type: text/plain"));
            assert!(reqs[3].body.contains(&format!("name=\"{css_hash}\"")));
            assert!(reqs[3].body.contains("Content-Type: text/css"));
            assert!(reqs[3].body.contains(&STANDARD.encode(body_bytes)));
        });
    }

    #[test]
    fn free_plan_limits_catch_cron_overage_and_degrade_gracefully_on_d1_403() {
        run(async {
            let five_crons = json!({"success":true,"result":{"schedules":[{"cron":"* * * * *"},{"cron":"0 * * * *"},{"cron":"0 0 * * *"},{"cron":"0 0 * * 0"},{"cron":"0 6 * * *"}]}});
            let replies = vec![
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"a"}]}"#),
                MockReply::json(
                    "403 Forbidden",
                    r#"{"success":false,"errors":[{"code":10000,"message":"no d1 perm"}]}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"schedules":[{"cron":"0 0 * * 0"}]}}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"a"}]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", five_crons.to_string()),
            ];
            let (base, _, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            let ok = api.check_free_plan_limits(ACCOUNT, true, false, 1).await.unwrap();
            assert_eq!(ok.usage.workers, 1);
            assert_eq!(ok.usage.cron_triggers, 1);
            assert_eq!(ok.warnings.len(), 1);
            let limit_err = api.check_free_plan_limits(ACCOUNT, true, false, 1).await.unwrap_err();
            assert!(matches!(
                limit_err,
                DeployError::PlanLimit(ref msg)
                    if msg.contains("5/5")
                        && msg.contains("6/5")
                        && msg.contains("SQLite Durable Object alarm()")
            ));
            handle.await.unwrap();
        });
    }

    #[test]
    fn free_plan_limits_warns_on_exact_five_of_five_cron_saturation_and_blocks_overage() {
        run(async {
            let three_crons = json!({"success":true,"result":{"schedules":[{"cron":"0 * * * *"},{"cron":"0 0 * * *"},{"cron":"0 6 * * *"}]}});
            let one_cron = json!({"success":true,"result":{"schedules":[{"cron":"0 0 * * 0"}]}});
            let five_crons = json!({"success":true,"result":{"schedules":[{"cron":"* * * * *"},{"cron":"0 * * * *"},{"cron":"0 0 * * *"},{"cron":"0 0 * * 0"},{"cron":"0 6 * * *"}]}});
            let replies = vec![
                // 1. Exact 5/5 saturation (3 + 1 existing, adding 1 = 5/5).
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"a"},{"id":"b"}]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", three_crons.to_string()),
                MockReply::json("200 OK", one_cron.to_string()),
                // 2. Overage (5 existing, adding 1 = 6/5).
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"a"}]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", five_crons.to_string()),
                // 3. Below ceiling (3 existing, adding 1 = 4/5).
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"a"}]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", three_crons.to_string()),
                // 4. adding_crons == 0 skips /schedules calls.
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"a"}]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);

            let sat = api.check_free_plan_limits(ACCOUNT, false, false, 1).await.unwrap();
            assert_eq!(sat.usage.cron_triggers, 4);
            assert_eq!(sat.warnings.len(), 1);
            assert!(sat.warnings[0].contains("5/5"));
            assert!(sat.warnings[0].contains("saturated"));
            assert!(sat.warnings[0].contains("SQLite Durable Object alarm()"));

            let over = api.check_free_plan_limits(ACCOUNT, false, false, 1).await.unwrap_err();
            assert!(matches!(
                over,
                DeployError::PlanLimit(ref msg)
                    if msg.contains("5/5")
                        && msg.contains("6/5")
                        && msg.contains("SQLite Durable Object alarm()")
            ));

            let below = api.check_free_plan_limits(ACCOUNT, false, false, 1).await.unwrap();
            assert_eq!(below.usage.cron_triggers, 3);
            assert!(below.warnings.is_empty());

            let reqs_before_zero = seen.lock().unwrap().len();
            let zero = api.check_free_plan_limits(ACCOUNT, false, false, 0).await.unwrap();
            assert_eq!(zero.usage.cron_triggers, 0);
            assert!(zero.warnings.is_empty());
            handle.await.unwrap();
            let new_reqs = seen.lock().unwrap();
            assert!(!new_reqs[reqs_before_zero..].iter().any(|r| r.target.ends_with("/schedules")));
        });
    }

    #[test]
    fn wait_for_health_retries_and_checks_expected_issuer() {
        run(async {
            let replies = vec![
                MockReply::json("503 Service Unavailable", r#"{"ok":false}"#),
                MockReply::json("200 OK", r#"{"issuer":"https://other.workers.dev"}"#),
                MockReply::json("200 OK", r#"{"issuer":"https://demo.co.workers.dev","ok":true}"#),
            ];
            let (base, _, handle) = mock_server(replies).await;
            let root = base.strip_suffix("/client/v4").unwrap();
            let http = reqwest::Client::new();
            let got = wait_for_health(
                &http,
                root,
                "/.well-known/oauth-authorization-server",
                Some("https://demo.co.workers.dev"),
                4,
                Duration::from_millis(1),
            )
            .await
            .unwrap();
            assert_eq!(got["ok"], json!(true));
            handle.await.unwrap();
        });
    }

    #[test]
    fn validate_health_path_defaults_and_rejects_unsafe_paths() {
        assert_eq!(validate_health_path(None).unwrap(), "/api/health");
        assert_eq!(validate_health_path(Some("")).unwrap(), "/api/health");
        assert_eq!(validate_health_path(Some("   \t\n ")).unwrap(), "/api/health");
        assert_eq!(validate_health_path(Some("/healthz")).unwrap(), "/healthz");
        assert_eq!(
            validate_health_path(Some("/.well-known/oauth-authorization-server")).unwrap(),
            "/.well-known/oauth-authorization-server"
        );

        for bad in [
            "api/health",
            "//evil.example/health",
            "/api//health",
            "/@evil",
            "/api/health?token=secret",
            "/api/health#frag",
            "/../secret",
            "/api/..",
            "/api\\health",
            "/api/health check",
            " /api/health",
            "/api/health\n",
            "/api/health\x00",
            "/api/health\x1f",
            "/api/health\x7f",
        ] {
            assert!(validate_health_path(Some(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn wait_for_health_rejects_invalid_path_before_request() {
        run(async {
            let http = reqwest::Client::new();
            let err = wait_for_health(
                &http,
                "https://demo.co.workers.dev",
                "//evil.example/health",
                None,
                1,
                Duration::from_millis(1),
            )
            .await
            .unwrap_err();
            assert_eq!(err, "Invalid Worker health path");
        });
    }

    #[test]
    fn remove_script_requires_success_or_structured_10007() {
        run(async {
            let replies = vec![
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"Worker not found"}]}"#,
                ),
                MockReply::json(
                    "400 Bad Request",
                    r#"{"success":false,"errors":[{"code":10007,"message":"Worker not found"}]}"#,
                ),
                MockReply::json("404 Not Found", "<html><body>Not Found</body></html>"),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10014,"message":"Other 404 error"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":7003,"message":"Could not route"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":7003,"message":"Could not route"},{"code":10007,"message":"Worker not found"}]}"#,
                ),
            ];
            let (base, _, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert!(api.remove_script(ACCOUNT, "demo").await.unwrap());
            assert!(!api.remove_script(ACCOUNT, "demo").await.unwrap());
            assert!(!api.remove_script(ACCOUNT, "demo").await.unwrap());
            assert!(matches!(
                api.remove_script(ACCOUNT, "demo").await,
                Err(DeployError::Network(_))
            ));
            assert!(matches!(
                api.remove_script(ACCOUNT, "demo").await,
                Err(DeployError::Refused(_))
            ));
            assert!(matches!(
                api.remove_script(ACCOUNT, "demo").await,
                Err(DeployError::Refused(_))
            ));
            assert!(matches!(
                api.remove_script(ACCOUNT, "demo").await,
                Err(DeployError::Refused(_))
            ));
            handle.await.unwrap();
        });
    }

    #[test]
    fn kv_zone_domain_and_route_validators_reject_unsafe_inputs() {
        let kv_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        assert_eq!(validate_kv_namespace_id(&format!(" {kv_id} ")).unwrap(), kv_id);
        assert!(validate_kv_namespace_id("too-short").is_err());
        assert_eq!(validate_zone_id(kv_id).unwrap(), kv_id);
        assert!(validate_zone_id("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz").is_err());

        assert_eq!(validate_kv_namespace_title(" room_kv-1.v2 ").unwrap(), "room_kv-1.v2");
        assert!(validate_kv_namespace_title("-bad").is_err());
        assert!(validate_kv_namespace_title("bad/title").is_err());
        assert!(validate_kv_namespace_title(&"a".repeat(65)).is_err());

        assert_eq!(validate_worker_environment(" Production ").unwrap(), "production");
        assert!(validate_worker_environment("bad env").is_err());

        assert_eq!(validate_hostname("  Room.Example.ORG ").unwrap(), "room.example.org");
        for bad in [
            "*.example.org",
            "https://example.org",
            "example.org/path",
            "example.org:443",
            "127.0.0.1",
            "localhost",
            "room.local",
            "room.internal",
            "singlelabel",
            "-bad.example.org",
        ] {
            assert!(validate_hostname(bad).is_err(), "{bad}");
        }

        assert_eq!(
            validate_route_pattern("*.Room.Example.ORG/mcp/*").unwrap(),
            "*.room.example.org/mcp/*"
        );
        assert_eq!(extract_route_hostname("*.Room.Example.ORG/mcp/*").unwrap(), "room.example.org");
        for bad in [
            "https://example.org/*",
            "example.org//double",
            "example.org/../secret",
            "example.org/?q=1",
            "localhost/*",
        ] {
            assert!(validate_route_pattern(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn ensure_kv_namespace_pages_creates_and_recovers_from_10014_race() {
        run(async {
            let p1 = json!({
                "success": true,
                "result": [{ "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "title": "first-kv" }],
                "result_info": { "page": 1, "total_pages": 2 }
            });
            let p2 = json!({
                "success": true,
                "result": [{ "id": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "title": "existing-kv" }],
                "result_info": { "page": 2, "total_pages": 2 }
            });
            let replies = vec![
                // 1. Existing found on page 2.
                MockReply::json("200 OK", p1.to_string()),
                MockReply::json("200 OK", p2.to_string()),
                // 2. Missing -> POST creates.
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[],"result_info":{"page":1,"total_pages":1}}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"id":"cccccccccccccccccccccccccccccccc","title":"new-kv"}}"#,
                ),
                // 3. Race: initial list empty -> POST 400 code 10014 -> re-list finds it.
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[],"result_info":{"page":1,"total_pages":1}}"#,
                ),
                MockReply::json(
                    "400 Bad Request",
                    r#"{"success":false,"errors":[{"code":10014,"message":"namespace title already exists"}]}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"id":"dddddddddddddddddddddddddddddddd","title":"race-kv"}],"result_info":{"page":1,"total_pages":1}}"#,
                ),
                // 4. Race: initial list empty -> POST 409 conflict -> re-list finds it.
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[],"result_info":{"page":1,"total_pages":1}}"#,
                ),
                MockReply::json(
                    "409 Conflict",
                    r#"{"success":false,"errors":[{"code":10014,"message":"namespace already exists"}]}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"id":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","title":"race-409"}],"result_info":{"page":1,"total_pages":1}}"#,
                ),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);

            let existing = api.ensure_kv_namespace(ACCOUNT, "existing-kv").await.unwrap();
            assert_eq!(existing.id, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

            let created = api.ensure_kv_namespace(ACCOUNT, "new-kv").await.unwrap();
            assert_eq!(created.id, "cccccccccccccccccccccccccccccccc");

            let raced = api.ensure_kv_namespace(ACCOUNT, "race-kv").await.unwrap();
            assert_eq!(raced.id, "dddddddddddddddddddddddddddddddd");

            let raced_409 = api.ensure_kv_namespace(ACCOUNT, "race-409").await.unwrap();
            assert_eq!(raced_409.id, "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");

            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(
                reqs[0].target,
                format!("/accounts/{ACCOUNT}/storage/kv/namespaces?per_page=100&page=1")
            );
            assert_eq!(
                reqs[1].target,
                format!("/accounts/{ACCOUNT}/storage/kv/namespaces?per_page=100&page=2")
            );
            assert_eq!(reqs[3].method, "POST");
        });
    }

    #[test]
    fn zone_lookup_custom_domain_and_worker_route_lifecycle_work() {
        run(async {
            let zone_id = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
            let replies = vec![
                // find_zone_for_hostname walks app.room.example.org -> room.example.org -> example.org
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":[{{"id":"ffffffffffffffffffffffffffffffff","name":"example.org","status":"pending"}},{{"id":"{zone_id}","name":"example.org","status":"active"}}]}}"#
                    ),
                ),
                // attach_custom_domain PUT
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":{{"id":"dom-1","zone_id":"{zone_id}","zone_name":"example.org","hostname":"app.room.example.org","service":"room-web","environment":"production"}}}}"#
                    ),
                ),
                // ensure_worker_route: create new
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"id":"rt-1","pattern":"mcp.example.org/*","script":"room-mcp"}}"#,
                ),
                // ensure_worker_route: idempotent noop when script matches (case-insensitive host)
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"id":"rt-1","pattern":"MCP.Example.ORG/*","script":"room-mcp"}]}"#,
                ),
                // ensure_worker_route: updates existing pointing to old script
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"id":"rt-1","pattern":"mcp.example.org/*","script":"old-mcp"}]}"#,
                ),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"id":"rt-1","pattern":"mcp.example.org/*","script":"room-mcp"}}"#,
                ),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);

            let dom = api
                .attach_custom_domain(ACCOUNT, "room-web", "app.room.example.org", None, None)
                .await
                .unwrap();
            assert_eq!(dom.zone_id, zone_id);
            assert_eq!(dom.environment.as_deref(), Some("production"));

            let created = api
                .ensure_worker_route(ACCOUNT, Some(zone_id), "mcp.example.org/*", "room-mcp")
                .await
                .unwrap();
            assert_eq!(created.id, "rt-1");

            let noop = api
                .ensure_worker_route(ACCOUNT, Some(zone_id), "mcp.example.org/*", "room-mcp")
                .await
                .unwrap();
            assert_eq!(noop.script.as_deref(), Some("room-mcp"));

            let updated = api
                .ensure_worker_route(ACCOUNT, Some(zone_id), "mcp.example.org/*", "room-mcp")
                .await
                .unwrap();
            assert_eq!(updated.script.as_deref(), Some("room-mcp"));

            handle.await.unwrap();
            let reqs = seen.lock().unwrap();
            assert_eq!(reqs[3].method, "PUT");
            assert_eq!(reqs[3].target, format!("/accounts/{ACCOUNT}/workers/domains"));
            assert_eq!(reqs[5].method, "POST");
            assert_eq!(reqs[8].method, "PUT");
            assert_eq!(reqs[8].target, format!("/zones/{zone_id}/workers/routes/rt-1"));
        });
    }

    #[test]
    fn check_free_plan_limits_multi_blocks_worker_and_d1_overage() {
        run(async {
            let ninety_nine: Vec<Value> =
                (0..99).map(|i| json!({ "id": format!("w-{i}") })).collect();
            let nine_d1: Vec<Value> =
                (0..9).map(|i| json!({ "uuid": D1_UUID, "name": format!("db-{i}") })).collect();
            let replies = vec![
                // 99 existing + adding 2 = 101 > 100
                MockReply::json(
                    "200 OK",
                    json!({ "success": true, "result": ninety_nine }).to_string(),
                ),
                // 1 worker, 9 existing D1 + adding 2 = 11 > 10
                MockReply::json("200 OK", r#"{"success":true,"result":[{"id":"w-0"}]}"#),
                MockReply::json(
                    "200 OK",
                    json!({ "success": true, "result": nine_d1 }).to_string(),
                ),
            ];
            let (base, _, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);

            let worker_err = api.check_free_plan_limits_multi(ACCOUNT, 2, 0, 0).await.unwrap_err();
            assert!(
                matches!(worker_err, DeployError::PlanLimit(ref m) if m.contains("99") && m.contains("adding 2"))
            );

            let d1_err = api.check_free_plan_limits_multi(ACCOUNT, 0, 2, 0).await.unwrap_err();
            assert!(
                matches!(d1_err, DeployError::PlanLimit(ref m) if m.contains("9") && m.contains("adding 2"))
            );

            handle.await.unwrap();
        });
    }

    #[test]
    fn script_secret_names_extracts_secret_text_bindings_or_none_on_404() {
        run(async {
            let settings = json!({
                "success": true,
                "result": {
                    "bindings": [
                        { "type": "d1", "name": "DB", "id": D1_UUID },
                        { "type": "secret_text", "name": "PQ_SIGNING_SEED_V2" },
                        { "type": "plain_text", "name": "PUBLIC_VAR", "text": "ok" },
                        { "type": "secret_text", "name": "PQ_VERIFY_KEYS_V2" }
                    ]
                }
            });
            let replies = vec![
                MockReply::json("200 OK", settings.to_string()),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
            ];
            let (base, _, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            assert_eq!(
                api.script_secret_names(ACCOUNT, "demo").await.unwrap(),
                Some(vec![String::from("PQ_SIGNING_SEED_V2"), String::from("PQ_VERIFY_KEYS_V2")])
            );
            assert_eq!(api.script_secret_names(ACCOUNT, "missing").await.unwrap(), None);
            handle.await.unwrap();
        });
    }
}
