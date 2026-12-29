//! Cloudflare Artifacts control-plane client, short-lived token management, and free-tier guards.
//!
//! Pure Rust with zero Tauri dependencies. Control-plane requests use the buyer's Cloudflare OAuth
//! token strictly against `/accounts/{account_id}/artifacts/...`. Repo-scoped tokens stay wrapped
//! in [`RepoToken`] (`Zeroizing<String>`, never `Serialize`, redacted `Debug`) and are never cached
//! in module scope or exposed to a web layer.

use std::{fmt, future::Future, time::Duration};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::{
    approval::ApprovalGate,
    cloudflare::{RetryPolicy, scrub, validate_account_id},
};

/// Cloudflare API v4 base URL.
pub const API: &str = crate::cloudflare::API;

/// Workers Free daily billed Artifacts operations limit.
pub const FREE_OPS_PER_DAY_LIMIT: u64 = 1_000;
/// Recommended safe daily billed Artifacts operations cap (90% headroom).
pub const FREE_OPS_PER_DAY_SAFE_CAP: u64 = 900;
/// Number of content reads that map to 1 billed Artifacts operation (rounded up).
pub const CONTENT_READS_PER_BILLED_OP: u64 = 100;
/// Number of token operations (create/revoke) that map to 1 billed Artifacts operation (rounded up).
pub const TOKEN_OPS_PER_BILLED_OP: u64 = 5;

/// Workers Free account-wide Artifacts storage limit (100 MB).
pub const FREE_ACCOUNT_STORAGE_BYTES_LIMIT: u64 = 100_000_000;
/// Recommended safe account-wide Artifacts storage cap (90 MB).
pub const FREE_ACCOUNT_STORAGE_BYTES_SAFE_CAP: u64 = 90_000_000;
/// Workers Free per-repository Artifacts storage limit (32 MB).
pub const FREE_REPO_STORAGE_BYTES_LIMIT: u64 = 32_000_000;
/// Recommended safe per-repository Artifacts storage cap (28 MB).
pub const FREE_REPO_STORAGE_BYTES_SAFE_CAP: u64 = 28_000_000;

/// Platform maximum Git push size (64 MiB).
pub const MAX_PUSH_BYTES: u64 = 67_108_864;
/// Platform maximum single file size (32 MiB).
pub const MAX_FILE_BYTES: u64 = 33_554_432;
/// Platform maximum Git objects per push.
pub const MAX_OBJECTS_PER_PUSH: u64 = 50_000;
/// Platform maximum ref updates payload per push (1 MiB).
pub const MAX_REF_UPDATES_BYTES: u64 = 1_048_576;
/// Platform maximum files and subfolders in a single directory.
pub const MAX_ENTRIES_PER_FOLDER: u64 = 100_000;

/// Workers Free maximum repositories per account.
pub const FREE_MAX_REPOS_PER_ACCOUNT: usize = 1_000;
/// Recommended safe repositories cap per account (90% headroom).
pub const FREE_SAFE_REPOS_CAP: usize = 900;

/// Minimum namespace name length.
pub const NAMESPACE_MIN_LEN: usize = 2;
/// Maximum namespace name length.
pub const NAMESPACE_MAX_LEN: usize = 63;
/// Minimum repository name length.
pub const REPO_MIN_LEN: usize = 1;
/// Maximum repository name length.
pub const REPO_MAX_LEN: usize = 255;

/// Cloudflare Artifacts minimum token TTL (60 seconds).
pub const TOKEN_TTL_MIN_SECONDS: u64 = 60;
/// Cloudflare Artifacts platform maximum token TTL (1 year).
pub const TOKEN_TTL_MAX_SECONDS: u64 = 31_536_000;
/// Default short-lived repo-scoped token TTL enforced by Character Kit (15 minutes).
pub const DEFAULT_SHORT_TOKEN_TTL_SECONDS: u64 = 900;
/// Hard maximum short-lived repo-scoped token TTL enforced by Character Kit (1 hour).
pub const MAX_SHORT_TOKEN_TTL_SECONDS: u64 = 3_600;

// Official numeric error codes from developers.cloudflare.com/artifacts/api/errors/.
pub const ERR_AUTH_REQUIRED: u64 = 10000;
pub const ERR_AUTH_MALFORMED: u64 = 10001;
pub const ERR_AUTH_INVALID: u64 = 10002;
pub const ERR_AUTH_INSUFFICIENT_SCOPE: u64 = 10003;
pub const ERR_GATE_DENIED: u64 = 10004;
pub const ERR_INVALID_INPUT: u64 = 10100;
pub const ERR_INVALID_REPO_NAME: u64 = 10101;
pub const ERR_INVALID_TOKEN_FORMAT: u64 = 10102;
pub const ERR_INVALID_TTL: u64 = 10103;
pub const ERR_NOT_FOUND: u64 = 10200;
pub const ERR_ALREADY_EXISTS: u64 = 10201;
pub const ERR_NAMESPACE_NOT_EMPTY: u64 = 10202;
pub const ERR_IMPORT_IN_PROGRESS: u64 = 10302;
pub const ERR_FORK_IN_PROGRESS: u64 = 10303;
pub const ERR_CREATE_IN_PROGRESS: u64 = 10304;
pub const ERR_NAMESPACE_DELETION_IN_PROGRESS: u64 = 10305;
pub const ERR_NAMESPACE_ACTIVATION_IN_PROGRESS: u64 = 10306;
pub const ERR_OPS_LIMIT_EXCEEDED: u64 = 10307;
pub const ERR_STORAGE_LIMIT_EXCEEDED: u64 = 10308;
pub const ERR_REPO_COUNT_LIMIT_EXCEEDED: u64 = 10309;
pub const ERR_UPSTREAM_UNAVAILABLE: u64 = 10401;
pub const ERR_MEMORY_LIMIT: u64 = 10402;
pub const ERR_RATE_LIMITED: u64 = 10403;

const IN_PROGRESS_CODES: [u64; 5] = [
    ERR_IMPORT_IN_PROGRESS,
    ERR_FORK_IN_PROGRESS,
    ERR_CREATE_IN_PROGRESS,
    ERR_NAMESPACE_DELETION_IN_PROGRESS,
    ERR_NAMESPACE_ACTIVATION_IN_PROGRESS,
];

const MAX_LIST_LIMIT: usize = 200;
const MAX_TOKEN_ID_LEN: usize = 128;

/// Why an Artifacts validation, approval, budget, or API call stopped.
/// All `detail` strings are scrubbed of bearer tokens and repo-scoped plaintext secrets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ArtifactsError {
    InvalidInput(String),
    Expired,
    InsufficientScope(String),
    NotFound(String),
    AlreadyExists(String),
    InProgress(String),
    PlanLimit { metric: Option<String>, detail: String },
    RateLimited(String),
    ApprovalDenied(String),
    Network(String),
    Refused(String),
}

impl fmt::Display for ArtifactsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(msg)
            | Self::InsufficientScope(msg)
            | Self::NotFound(msg)
            | Self::AlreadyExists(msg)
            | Self::InProgress(msg)
            | Self::RateLimited(msg)
            | Self::ApprovalDenied(msg)
            | Self::Network(msg)
            | Self::Refused(msg) => f.write_str(msg),
            Self::Expired => f.write_str("Cloudflare session expired; reconnect and try again"),
            Self::PlanLimit { metric: Some(m), detail } => write!(f, "{detail} (metric: {m})"),
            Self::PlanLimit { metric: None, detail } => f.write_str(detail),
        }
    }
}

impl std::error::Error for ArtifactsError {}

/// Optional data-localization jurisdiction for a Cloudflare Artifacts namespace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Jurisdiction {
    Unrestricted,
    Eu,
    Us,
    Fedramp,
}

/// Access scope granted by a repo-scoped Artifacts token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenScope {
    Read,
    Write,
}

impl TokenScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}

/// Metadata describing an Artifacts namespace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamespaceInfo {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub namespace: Option<String>,
    #[serde(default)]
    pub jurisdiction: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

/// One page of Artifacts namespaces returned by `list_namespaces`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamespaceListPage {
    pub namespaces: Vec<NamespaceInfo>,
    pub cursor: Option<String>,
}

/// Metadata describing an Artifacts repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoInfo {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub default_branch: String,
    #[serde(default)]
    pub remote: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub last_push_at: Option<String>,
}

/// One page of Artifacts repositories returned by `list_repos`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoListPage {
    pub repos: Vec<RepoInfo>,
    pub cursor: Option<String>,
}

/// Request payload for creating a repository in a namespace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateRepoRequest {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_branch: Option<String>,
    #[serde(default)]
    pub read_only: bool,
}

/// Request payload for minting a short-lived repo-scoped token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateTokenRequest {
    pub repo: String,
    pub scope: TokenScope,
    #[serde(default = "default_short_ttl")]
    pub ttl: u64,
}

const fn default_short_ttl() -> u64 {
    DEFAULT_SHORT_TOKEN_TTL_SECONDS
}

/// Web-safe metadata summary of a minted repo token (contains zero plaintext secret).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoTokenSummary {
    pub id: Option<String>,
    pub namespace: String,
    pub repo: String,
    pub scope: TokenScope,
    pub expires_at: Option<String>,
}

/// Secret-bearing repo-scoped Artifacts token held strictly in native memory.
///
/// Intentionally does NOT implement `Serialize` and redacts `plaintext` in `Debug`.
pub struct RepoToken {
    id: Option<String>,
    namespace: String,
    repo: String,
    scope: TokenScope,
    expires_at: Option<String>,
    plaintext: Zeroizing<String>,
}

impl fmt::Debug for RepoToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RepoToken")
            .field("id", &self.id)
            .field("namespace", &self.namespace)
            .field("repo", &self.repo)
            .field("scope", &self.scope)
            .field("expires_at", &self.expires_at)
            .field("plaintext", &"[redacted]")
            .finish()
    }
}

impl RepoToken {
    fn new(
        id: Option<String>,
        namespace: String,
        repo: String,
        scope: TokenScope,
        expires_at: Option<String>,
        plaintext: Zeroizing<String>,
    ) -> Self {
        Self { id, namespace, repo, scope, expires_at, plaintext }
    }

    /// Returns the full token string (including `?expires=...` suffix) for Bearer headers.
    pub fn plaintext(&self) -> &str {
        self.plaintext.as_str()
    }

    /// Returns the token portion before `?expires=` for Git Basic auth password usage.
    pub fn git_basic_password(&self) -> &str {
        strip_token_expiry(self.plaintext.as_str())
    }

    /// Returns the web-safe token summary omitting `plaintext`.
    pub fn summary(&self) -> RepoTokenSummary {
        RepoTokenSummary {
            id: self.id.clone(),
            namespace: self.namespace.clone(),
            repo: self.repo.clone(),
            scope: self.scope,
            expires_at: self.expires_at.clone(),
        }
    }
}

/// Result of creating a new repository, bundling metadata with its redacted initial token.
///
/// Intentionally does NOT implement `Serialize` so the initial token cannot leak via IPC JSON.
pub struct CreatedRepo {
    repo: RepoInfo,
    initial_token: RepoToken,
}

impl fmt::Debug for CreatedRepo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreatedRepo")
            .field("repo", &self.repo)
            .field("initial_token", &self.initial_token)
            .finish()
    }
}

impl CreatedRepo {
    pub fn repo(&self) -> &RepoInfo {
        &self.repo
    }

    pub fn initial_token(&self) -> &RepoToken {
        &self.initial_token
    }
}

/// Outcome of [`ArtifactsApi::ensure_repo`].
#[derive(Debug)]
pub enum EnsureRepoOutcome {
    Existing(RepoInfo),
    Created(CreatedRepo),
}

impl EnsureRepoOutcome {
    pub fn repo(&self) -> &RepoInfo {
        match self {
            Self::Existing(info) => info,
            Self::Created(created) => created.repo(),
        }
    }
}

/// Operation counts converted into billed Cloudflare Artifacts daily operations.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactsOpsInput {
    pub standard_ops: u64,
    pub content_reads: u64,
    pub token_ops: u64,
}

/// Metrics tracked by [`evaluate_budget`] and [`enforce_budget`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactsBudgetMetric {
    OpsPerDay,
    AccountStorageBytes,
    RepoStorageBytes,
    PushBytes,
    FileBytes,
    ObjectsPerPush,
    RefUpdatesBytes,
    FolderEntries,
    RepoCount,
}

impl ArtifactsBudgetMetric {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OpsPerDay => "ops_per_day",
            Self::AccountStorageBytes => "account_storage_bytes",
            Self::RepoStorageBytes => "repo_storage_bytes",
            Self::PushBytes => "push_bytes",
            Self::FileBytes => "file_bytes",
            Self::ObjectsPerPush => "objects_per_push",
            Self::RefUpdatesBytes => "ref_updates_bytes",
            Self::FolderEntries => "folder_entries",
            Self::RepoCount => "repo_count",
        }
    }
}

/// Optional caller-configured budget caps bounded at or below Workers Free hard limits.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactsBudgetCaps {
    pub ops_per_day: Option<u64>,
    pub account_storage_bytes: Option<u64>,
    pub repo_storage_bytes: Option<u64>,
    pub max_push_bytes: Option<u64>,
    pub max_file_bytes: Option<u64>,
    pub max_objects_per_push: Option<u64>,
    pub max_ref_updates_bytes: Option<u64>,
    pub max_entries_per_folder: Option<u64>,
    pub max_repos: Option<usize>,
}

/// Usage snapshot and requested delta evaluated by [`evaluate_budget`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactsBudgetInput {
    pub used_ops: u64,
    pub requested_ops: u64,
    pub repo_bytes: u64,
    pub account_bytes: u64,
    pub requested_storage_bytes: u64,
    pub push_bytes: Option<u64>,
    pub file_bytes: Option<u64>,
    pub objects_in_push: Option<u64>,
    pub ref_updates_bytes: Option<u64>,
    pub folder_entries: Option<u64>,
    pub repo_count: Option<usize>,
    pub requested_repos: Option<usize>,
    #[serde(default)]
    pub caps: ArtifactsBudgetCaps,
}

/// Fail-closed evaluation result for Cloudflare Artifacts free-tier guardrails.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactsBudgetDecision {
    pub allowed: bool,
    pub status: u16,
    pub breached_metric: Option<ArtifactsBudgetMetric>,
    pub breached_metrics: Vec<ArtifactsBudgetMetric>,
}

fn validate_identifier<'a>(
    name: &'a str,
    min_len: usize,
    max_len: usize,
    kind: &str,
) -> Result<&'a str, ArtifactsError> {
    if name.is_empty() {
        return Err(ArtifactsError::InvalidInput(format!("Artifacts {kind} name cannot be empty")));
    }
    if name.len() < min_len || name.len() > max_len {
        return Err(ArtifactsError::InvalidInput(format!(
            "Artifacts {kind} name length must be between {min_len} and {max_len} characters"
        )));
    }
    let bytes = name.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return Err(ArtifactsError::InvalidInput(format!(
            "Artifacts {kind} name must start with an ASCII letter or digit"
        )));
    }
    if !bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'.' || *b == b'_' || *b == b'-') {
        return Err(ArtifactsError::InvalidInput(format!(
            "Artifacts {kind} name may only contain letters, digits, '.', '_', or '-'"
        )));
    }
    Ok(name)
}

/// Validates an Artifacts namespace name (`2..=63`, starts alphanumeric, `[A-Za-z0-9._-]`).
/// Does not silently trim whitespace.
pub fn validate_namespace_name(name: &str) -> Result<&str, ArtifactsError> {
    validate_identifier(name, NAMESPACE_MIN_LEN, NAMESPACE_MAX_LEN, "namespace")
}

/// Validates an Artifacts repository name (`1..=255`, starts alphanumeric, `[A-Za-z0-9._-]`).
/// Does not silently trim whitespace.
pub fn validate_repo_name(name: &str) -> Result<&str, ArtifactsError> {
    validate_identifier(name, REPO_MIN_LEN, REPO_MAX_LEN, "repository")
}

/// Validates a short-lived repo-scoped token TTL (`60..=effective_max <= 3600` seconds).
pub fn validate_token_ttl(
    ttl_seconds: u64,
    max_ttl_seconds: Option<u64>,
) -> Result<u64, ArtifactsError> {
    let effective_max = match max_ttl_seconds {
        Some(limit) => {
            if !(TOKEN_TTL_MIN_SECONDS..=MAX_SHORT_TOKEN_TTL_SECONDS).contains(&limit) {
                return Err(ArtifactsError::InvalidInput(format!(
                    "Artifacts max_ttl_seconds must be between {TOKEN_TTL_MIN_SECONDS} and {MAX_SHORT_TOKEN_TTL_SECONDS}"
                )));
            }
            limit
        }
        None => MAX_SHORT_TOKEN_TTL_SECONDS,
    };
    if ttl_seconds < TOKEN_TTL_MIN_SECONDS || ttl_seconds > effective_max {
        return Err(ArtifactsError::InvalidInput(format!(
            "Artifacts token TTL must be between {TOKEN_TTL_MIN_SECONDS} and {effective_max} seconds"
        )));
    }
    Ok(ttl_seconds)
}

/// Validates an Artifacts token ID (`1..=128`, `[A-Za-z0-9._-]`).
pub fn validate_token_id(id: &str) -> Result<&str, ArtifactsError> {
    if id.is_empty()
        || id.len() > MAX_TOKEN_ID_LEN
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    {
        return Err(ArtifactsError::InvalidInput(String::from("Invalid Artifacts token ID")));
    }
    Ok(id)
}

/// Strips the `?expires=<unix_seconds>` suffix for Git Basic auth password usage without assuming
/// a fixed token prefix.
pub fn strip_token_expiry(token: &str) -> &str {
    token.split_once("?expires=").map_or(token, |(prefix, _)| prefix)
}

const fn ceil_div_u64(numerator: u64, divisor: u64) -> u64 {
    if numerator == 0 {
        return 0;
    }
    let q = numerator / divisor;
    let r = numerator % divisor;
    if r == 0 { q } else { q + 1 }
}

/// Computes total billed Cloudflare Artifacts daily operations using exact integer ceiling math.
pub fn calculate_billed_ops(input: &ArtifactsOpsInput) -> Result<u64, ArtifactsError> {
    let reads = ceil_div_u64(input.content_reads, CONTENT_READS_PER_BILLED_OP);
    let tokens = ceil_div_u64(input.token_ops, TOKEN_OPS_PER_BILLED_OP);
    input.standard_ops.checked_add(reads).and_then(|sum| sum.checked_add(tokens)).ok_or_else(|| {
        ArtifactsError::InvalidInput(String::from("Billed Artifacts ops overflow u64"))
    })
}

fn bounded_cap_u64(
    value: Option<u64>,
    default: u64,
    hard: u64,
    label: &str,
) -> Result<u64, ArtifactsError> {
    let cap = value.unwrap_or(default);
    if cap > hard {
        return Err(ArtifactsError::InvalidInput(format!(
            "{label} cap {cap} exceeds Free Tier limit {hard}"
        )));
    }
    Ok(cap)
}

fn bounded_cap_usize(
    value: Option<usize>,
    default: usize,
    hard: usize,
    label: &str,
) -> Result<usize, ArtifactsError> {
    let cap = value.unwrap_or(default);
    if cap > hard {
        return Err(ArtifactsError::InvalidInput(format!(
            "{label} cap {cap} exceeds Free Tier limit {hard}"
        )));
    }
    Ok(cap)
}

/// Evaluates Cloudflare Artifacts usage and deltas against Workers Free limits and safe caps.
pub fn evaluate_budget(
    input: &ArtifactsBudgetInput,
) -> Result<ArtifactsBudgetDecision, ArtifactsError> {
    let ops_cap = bounded_cap_u64(
        input.caps.ops_per_day,
        FREE_OPS_PER_DAY_SAFE_CAP,
        FREE_OPS_PER_DAY_LIMIT,
        "ops_per_day",
    )?;
    let account_cap = bounded_cap_u64(
        input.caps.account_storage_bytes,
        FREE_ACCOUNT_STORAGE_BYTES_SAFE_CAP,
        FREE_ACCOUNT_STORAGE_BYTES_LIMIT,
        "account_storage_bytes",
    )?;
    let repo_cap = bounded_cap_u64(
        input.caps.repo_storage_bytes,
        FREE_REPO_STORAGE_BYTES_SAFE_CAP,
        FREE_REPO_STORAGE_BYTES_LIMIT,
        "repo_storage_bytes",
    )?;
    let push_cap = bounded_cap_u64(
        input.caps.max_push_bytes,
        MAX_PUSH_BYTES,
        MAX_PUSH_BYTES,
        "max_push_bytes",
    )?;
    let file_cap = bounded_cap_u64(
        input.caps.max_file_bytes,
        MAX_FILE_BYTES,
        MAX_FILE_BYTES,
        "max_file_bytes",
    )?;
    let objects_cap = bounded_cap_u64(
        input.caps.max_objects_per_push,
        MAX_OBJECTS_PER_PUSH,
        MAX_OBJECTS_PER_PUSH,
        "max_objects_per_push",
    )?;
    let ref_updates_cap = bounded_cap_u64(
        input.caps.max_ref_updates_bytes,
        MAX_REF_UPDATES_BYTES,
        MAX_REF_UPDATES_BYTES,
        "max_ref_updates_bytes",
    )?;
    let folder_cap = bounded_cap_u64(
        input.caps.max_entries_per_folder,
        MAX_ENTRIES_PER_FOLDER,
        MAX_ENTRIES_PER_FOLDER,
        "max_entries_per_folder",
    )?;
    let repos_cap = bounded_cap_usize(
        input.caps.max_repos,
        FREE_SAFE_REPOS_CAP,
        FREE_MAX_REPOS_PER_ACCOUNT,
        "max_repos",
    )?;

    let projected_ops = input.used_ops.checked_add(input.requested_ops).ok_or_else(|| {
        ArtifactsError::InvalidInput(String::from("used_ops + requested_ops overflows u64"))
    })?;
    let projected_account =
        input.account_bytes.checked_add(input.requested_storage_bytes).ok_or_else(|| {
            ArtifactsError::InvalidInput(String::from(
                "account_bytes + requested_storage_bytes overflows u64",
            ))
        })?;
    let projected_repo =
        input.repo_bytes.checked_add(input.requested_storage_bytes).ok_or_else(|| {
            ArtifactsError::InvalidInput(String::from(
                "repo_bytes + requested_storage_bytes overflows u64",
            ))
        })?;

    let mut breached = Vec::new();
    if projected_ops > ops_cap {
        breached.push(ArtifactsBudgetMetric::OpsPerDay);
    }
    if projected_account > account_cap {
        breached.push(ArtifactsBudgetMetric::AccountStorageBytes);
    }
    if projected_repo > repo_cap {
        breached.push(ArtifactsBudgetMetric::RepoStorageBytes);
    }
    if let Some(push) = input.push_bytes
        && push > push_cap
    {
        breached.push(ArtifactsBudgetMetric::PushBytes);
    }
    if let Some(file) = input.file_bytes
        && file > file_cap
    {
        breached.push(ArtifactsBudgetMetric::FileBytes);
    }
    if let Some(objs) = input.objects_in_push
        && objs > objects_cap
    {
        breached.push(ArtifactsBudgetMetric::ObjectsPerPush);
    }
    if let Some(refs) = input.ref_updates_bytes
        && refs > ref_updates_cap
    {
        breached.push(ArtifactsBudgetMetric::RefUpdatesBytes);
    }
    if let Some(entries) = input.folder_entries
        && entries > folder_cap
    {
        breached.push(ArtifactsBudgetMetric::FolderEntries);
    }
    if input.repo_count.is_some() || input.requested_repos.is_some() {
        let count = input.repo_count.unwrap_or(0);
        let delta = input.requested_repos.unwrap_or(0);
        let projected_repos = count.checked_add(delta).ok_or_else(|| {
            ArtifactsError::InvalidInput(String::from("repo_count + requested_repos overflows"))
        })?;
        if projected_repos > repos_cap {
            breached.push(ArtifactsBudgetMetric::RepoCount);
        }
    }

    let allowed = breached.is_empty();
    Ok(ArtifactsBudgetDecision {
        allowed,
        status: if allowed { 200 } else { 429 },
        breached_metric: breached.first().copied(),
        breached_metrics: breached,
    })
}

/// Evaluates [`ArtifactsBudgetInput`] and returns [`ArtifactsError::PlanLimit`] when capped.
pub fn enforce_budget(
    input: &ArtifactsBudgetInput,
) -> Result<ArtifactsBudgetDecision, ArtifactsError> {
    let decision = evaluate_budget(input)?;
    if decision.allowed {
        return Ok(decision);
    }
    let metric = decision.breached_metric.map(|m| m.as_str().to_owned());
    let detail = format!(
        "Cloudflare Artifacts free-tier cap exceeded ({})",
        metric.as_deref().unwrap_or("unknown")
    );
    Err(ArtifactsError::PlanLimit { metric, detail })
}

/// Builds a web-safe Wax Seal approval JSON summary for creating an Artifacts repository.
pub fn approval_summary_create_repo(
    account_id: &str,
    namespace: &str,
    req: &CreateRepoRequest,
) -> Value {
    json!({
        "action": "artifacts_create_repo",
        "accountId": account_id,
        "namespace": namespace,
        "repo": req.name,
        "description": req.description,
        "defaultBranch": req.default_branch,
        "readOnly": req.read_only,
    })
}

/// Builds a web-safe Wax Seal approval JSON summary for minting a short-lived repo token.
pub fn approval_summary_create_token(
    account_id: &str,
    namespace: &str,
    req: &CreateTokenRequest,
) -> Value {
    json!({
        "action": "artifacts_create_token",
        "accountId": account_id,
        "namespace": namespace,
        "repo": req.repo,
        "scope": req.scope.as_str(),
        "ttlSeconds": req.ttl,
    })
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

fn url_encode_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use fmt::Write as _;
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

fn extract_cursor(answer: &Value) -> Option<String> {
    answer
        .get("result_info")
        .and_then(|info| info.get("cursor"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn clean_input_err(err: impl fmt::Display) -> ArtifactsError {
    ArtifactsError::InvalidInput(err.to_string())
}

/// Cloudflare Artifacts REST API v4 client holding a caller-borrowed bearer token.
pub struct ArtifactsApi<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    pub bearer: &'a str,
    pub retry: RetryPolicy,
}

impl<'a> ArtifactsApi<'a> {
    /// Creates a client targeting [`API`] with the default [`RetryPolicy`].
    pub fn new(http: &'a reqwest::Client, bearer: &'a str) -> Self {
        Self::with_base(http, API, bearer)
    }

    /// Creates a client targeting `base` (for local mock servers) with the default [`RetryPolicy`].
    pub fn with_base(http: &'a reqwest::Client, base: &'a str, bearer: &'a str) -> Self {
        Self { http, base: base.trim_end_matches('/'), bearer, retry: RetryPolicy::default() }
    }

    fn clean_text(&self, raw: &str, extra_secret: Option<&str>) -> String {
        let scrubbed = scrub(raw, self.bearer);
        extra_secret.map_or(scrubbed.clone(), |s| scrub(&scrubbed, s))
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

    fn map_error(&self, status: u16, answer: &Value, extra_secret: Option<&str>) -> ArtifactsError {
        let errs = api_errors(answer);
        let words = self.extract_words(status, answer, extra_secret);

        if has_code(errs, &[ERR_OPS_LIMIT_EXCEEDED]) {
            return ArtifactsError::PlanLimit {
                metric: Some(String::from("ops_per_day")),
                detail: words,
            };
        }
        if has_code(errs, &[ERR_STORAGE_LIMIT_EXCEEDED]) {
            return ArtifactsError::PlanLimit {
                metric: Some(String::from("storage_bytes")),
                detail: words,
            };
        }
        if has_code(errs, &[ERR_REPO_COUNT_LIMIT_EXCEEDED]) {
            return ArtifactsError::PlanLimit {
                metric: Some(String::from("repo_count")),
                detail: words,
            };
        }
        if has_code(errs, &[ERR_MEMORY_LIMIT]) {
            return ArtifactsError::PlanLimit {
                metric: Some(String::from("memory_limit")),
                detail: words,
            };
        }
        if has_code(errs, &[ERR_RATE_LIMITED]) || status == 429 {
            return ArtifactsError::RateLimited(words);
        }
        if has_code(errs, &[ERR_ALREADY_EXISTS]) {
            return ArtifactsError::AlreadyExists(words);
        }
        if has_code(errs, &IN_PROGRESS_CODES) {
            return ArtifactsError::InProgress(words);
        }
        if has_code(errs, &[ERR_NOT_FOUND]) {
            return ArtifactsError::NotFound(words);
        }
        if has_code(errs, &[ERR_AUTH_INSUFFICIENT_SCOPE, ERR_GATE_DENIED]) {
            return ArtifactsError::InsufficientScope(words);
        }
        if has_code(errs, &[ERR_AUTH_REQUIRED, ERR_AUTH_MALFORMED, ERR_AUTH_INVALID])
            || status == 401
        {
            return ArtifactsError::Expired;
        }
        if has_code(
            errs,
            &[ERR_INVALID_INPUT, ERR_INVALID_REPO_NAME, ERR_INVALID_TOKEN_FORMAT, ERR_INVALID_TTL],
        ) {
            return ArtifactsError::InvalidInput(words);
        }
        if status == 403 {
            return ArtifactsError::InsufficientScope(words);
        }
        if status == 404 {
            return ArtifactsError::NotFound(words);
        }
        if status == 409 {
            return ArtifactsError::AlreadyExists(words);
        }
        if status >= 500 || has_code(errs, &[ERR_UPSTREAM_UNAVAILABLE]) {
            return ArtifactsError::Network(words);
        }
        ArtifactsError::Refused(words)
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<Vec<u8>>,
        extra_secret: Option<&str>,
    ) -> Result<(u16, Option<Value>), ArtifactsError> {
        let url = format!("{}{path}", self.base);
        for attempt in 0..=self.retry.max_retries {
            let mut req = self.http.request(method.clone(), &url).bearer_auth(self.bearer);
            if let Some(ref bytes) = body {
                req = req.header("content-type", "application/json").body(bytes.clone());
            }
            let resp = req.send().await.map_err(|e| {
                ArtifactsError::Network(self.clean_text(&e.without_url().to_string(), extra_secret))
            })?;
            let status = resp.status().as_u16();
            let retry_after_header = resp
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(ToOwned::to_owned);
            let text = resp.text().await.map_err(|e| {
                ArtifactsError::Network(self.clean_text(&e.without_url().to_string(), extra_secret))
            })?;
            let parsed = serde_json::from_str::<Value>(&text).ok();
            if status == 429 {
                let is_quota_limit = parsed.as_ref().is_some_and(|a| {
                    has_code(
                        api_errors(a),
                        &[
                            ERR_OPS_LIMIT_EXCEEDED,
                            ERR_STORAGE_LIMIT_EXCEEDED,
                            ERR_REPO_COUNT_LIMIT_EXCEEDED,
                        ],
                    )
                });
                if is_quota_limit {
                    return Ok((status, parsed));
                }
                if attempt < self.retry.max_retries {
                    let wait = retry_delay(retry_after_header.as_deref(), self.retry);
                    tokio::time::sleep(wait).await;
                    continue;
                }
                let words = parsed
                    .as_ref()
                    .map(|a| self.extract_words(status, a, extra_secret))
                    .unwrap_or_else(|| String::from("Cloudflare Artifacts rate limit (HTTP 429)"));
                return Err(ArtifactsError::RateLimited(words));
            }
            return Ok((status, parsed));
        }
        Err(ArtifactsError::RateLimited(String::from("Cloudflare Artifacts rate limit (HTTP 429)")))
    }

    fn decode_envelope(
        &self,
        status: u16,
        answer: Option<Value>,
        extra_secret: Option<&str>,
    ) -> Result<(Value, Option<String>), ArtifactsError> {
        let Some(answer) = answer else {
            return Err(ArtifactsError::Network(format!(
                "Cloudflare Artifacts returned unreadable JSON (HTTP {status})"
            )));
        };
        if (200..300).contains(&status) && answer["success"] == true {
            let cursor = extract_cursor(&answer);
            let result = answer.get("result").cloned().unwrap_or(Value::Null);
            return Ok((result, cursor));
        }
        Err(self.map_error(status, &answer, extra_secret))
    }

    async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<(Value, Option<String>), ArtifactsError> {
        let encoded = match body {
            Some(val) => Some(serde_json::to_vec(val).map_err(clean_input_err)?),
            None => None,
        };
        let (status, answer) = self.send(method, path, encoded, None).await?;
        self.decode_envelope(status, answer, None)
    }

    async fn find(&self, path: &str) -> Result<Option<Value>, ArtifactsError> {
        let (status, answer) = self.send(Method::GET, path, None, None).await?;
        let is_not_found =
            |a: &Value| a["success"] != true && has_code(api_errors(a), &[ERR_NOT_FOUND]);
        if status == 404
            || (matches!(status, 200 | 400) && answer.as_ref().is_some_and(is_not_found))
        {
            return Ok(None);
        }
        self.decode_envelope(status, answer, None).map(|(val, _)| Some(val))
    }

    /// Looks up a namespace by name, returning `Ok(None)` when absent (`404` or `10200`).
    pub async fn get_namespace(
        &self,
        account_id: &str,
        namespace: &str,
    ) -> Result<Option<NamespaceInfo>, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let path = format!("/accounts/{acct}/artifacts/namespaces/{ns}");
        let Some(val) = self.find(&path).await? else {
            return Ok(None);
        };
        serde_json::from_value(val)
            .map(Some)
            .map_err(|e| ArtifactsError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Lists namespaces in `account_id`.
    pub async fn list_namespaces(
        &self,
        account_id: &str,
        limit: Option<usize>,
        cursor: Option<&str>,
    ) -> Result<NamespaceListPage, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let mut path = format!("/accounts/{acct}/artifacts/namespaces");
        let mut params = Vec::new();
        if let Some(lim) = limit {
            if lim == 0 || lim > MAX_LIST_LIMIT {
                return Err(ArtifactsError::InvalidInput(format!(
                    "list limit must be between 1 and {MAX_LIST_LIMIT}"
                )));
            }
            params.push(format!("limit={lim}"));
        }
        if let Some(cur) = cursor.filter(|c| !c.is_empty()) {
            params.push(format!("cursor={}", url_encode_query(cur)));
        }
        if !params.is_empty() {
            path.push('?');
            path.push_str(&params.join("&"));
        }
        let (val, next_cursor) = self.call(Method::GET, &path, None).await?;
        let namespaces: Vec<NamespaceInfo> = serde_json::from_value(val)
            .map_err(|e| ArtifactsError::Network(self.clean_text(&e.to_string(), None)))?;
        Ok(NamespaceListPage { namespaces, cursor: next_cursor })
    }

    /// Creates an Artifacts namespace in `account_id`.
    pub async fn create_namespace(
        &self,
        account_id: &str,
        namespace: &str,
        jurisdiction: Option<Jurisdiction>,
    ) -> Result<NamespaceInfo, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let mut payload = json!({ "namespace": ns });
        if let Some(jur) = jurisdiction
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert(
                String::from("jurisdiction"),
                serde_json::to_value(jur).map_err(clean_input_err)?,
            );
        }
        let path = format!("/accounts/{acct}/artifacts/namespaces");
        let (val, _) = self.call(Method::POST, &path, Some(&payload)).await?;
        serde_json::from_value(val)
            .map_err(|e| ArtifactsError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Returns an existing namespace or creates it, recovering from a concurrent `ALREADY_EXISTS`.
    pub async fn ensure_namespace(
        &self,
        account_id: &str,
        namespace: &str,
        jurisdiction: Option<Jurisdiction>,
    ) -> Result<NamespaceInfo, ArtifactsError> {
        if let Some(existing) = self.get_namespace(account_id, namespace).await? {
            return Ok(existing);
        }
        match self.create_namespace(account_id, namespace, jurisdiction).await {
            Ok(created) => Ok(created),
            Err(ArtifactsError::AlreadyExists(msg)) => self
                .get_namespace(account_id, namespace)
                .await?
                .ok_or(ArtifactsError::AlreadyExists(msg)),
            Err(err) => Err(err),
        }
    }

    /// Looks up a repository by name, returning `Ok(None)` when absent (`404` or `10200`).
    pub async fn get_repo(
        &self,
        account_id: &str,
        namespace: &str,
        repo: &str,
    ) -> Result<Option<RepoInfo>, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let repo_name = validate_repo_name(repo)?;
        let path = format!("/accounts/{acct}/artifacts/namespaces/{ns}/repos/{repo_name}");
        let Some(val) = self.find(&path).await? else {
            return Ok(None);
        };
        serde_json::from_value(val)
            .map(Some)
            .map_err(|e| ArtifactsError::Network(self.clean_text(&e.to_string(), None)))
    }

    /// Lists repositories inside `namespace`.
    pub async fn list_repos(
        &self,
        account_id: &str,
        namespace: &str,
        limit: Option<usize>,
        cursor: Option<&str>,
    ) -> Result<RepoListPage, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let mut path = format!("/accounts/{acct}/artifacts/namespaces/{ns}/repos");
        let mut params = Vec::new();
        if let Some(lim) = limit {
            if lim == 0 || lim > MAX_LIST_LIMIT {
                return Err(ArtifactsError::InvalidInput(format!(
                    "list limit must be between 1 and {MAX_LIST_LIMIT}"
                )));
            }
            params.push(format!("limit={lim}"));
        }
        if let Some(cur) = cursor.filter(|c| !c.is_empty()) {
            params.push(format!("cursor={}", url_encode_query(cur)));
        }
        if !params.is_empty() {
            path.push('?');
            path.push_str(&params.join("&"));
        }
        let (val, next_cursor) = self.call(Method::GET, &path, None).await?;
        let repos: Vec<RepoInfo> = serde_json::from_value(val)
            .map_err(|e| ArtifactsError::Network(self.clean_text(&e.to_string(), None)))?;
        Ok(RepoListPage { repos, cursor: next_cursor })
    }

    /// Creates a repository in `namespace` and wraps its initial token in [`CreatedRepo`].
    pub async fn create_repo(
        &self,
        account_id: &str,
        namespace: &str,
        req: &CreateRepoRequest,
    ) -> Result<CreatedRepo, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let repo_name = validate_repo_name(&req.name)?;
        let mut payload = json!({
            "name": repo_name,
            "read_only": req.read_only,
        });
        if let Some(obj) = payload.as_object_mut() {
            if let Some(ref desc) = req.description {
                obj.insert(String::from("description"), Value::String(desc.clone()));
            }
            if let Some(ref branch) = req.default_branch {
                if branch.trim().is_empty() {
                    return Err(ArtifactsError::InvalidInput(String::from(
                        "default_branch cannot be empty",
                    )));
                }
                obj.insert(String::from("default_branch"), Value::String(branch.clone()));
            }
        }
        let path = format!("/accounts/{acct}/artifacts/namespaces/{ns}/repos");
        let (val, _) = self.call(Method::POST, &path, Some(&payload)).await?;
        let raw_token = Zeroizing::new(
            val.get("token")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ArtifactsError::Network(String::from(
                        "Cloudflare Artifacts create_repo response omitted initial token",
                    ))
                })?
                .to_owned(),
        );
        let repo: RepoInfo = serde_json::from_value(val).map_err(|e| {
            ArtifactsError::Network(self.clean_text(&e.to_string(), Some(raw_token.as_str())))
        })?;
        let initial_token = RepoToken::new(
            None,
            ns.to_owned(),
            repo.name.clone(),
            TokenScope::Write,
            None,
            raw_token,
        );
        Ok(CreatedRepo { repo, initial_token })
    }

    /// Returns an existing repository or creates it, recovering from concurrent `ALREADY_EXISTS`.
    pub async fn ensure_repo(
        &self,
        account_id: &str,
        namespace: &str,
        req: &CreateRepoRequest,
    ) -> Result<EnsureRepoOutcome, ArtifactsError> {
        if let Some(existing) = self.get_repo(account_id, namespace, &req.name).await? {
            return Ok(EnsureRepoOutcome::Existing(existing));
        }
        match self.create_repo(account_id, namespace, req).await {
            Ok(created) => Ok(EnsureRepoOutcome::Created(created)),
            Err(ArtifactsError::AlreadyExists(msg)) => self
                .get_repo(account_id, namespace, &req.name)
                .await?
                .map(EnsureRepoOutcome::Existing)
                .ok_or(ArtifactsError::AlreadyExists(msg)),
            Err(err) => Err(err),
        }
    }

    /// Mints a short-lived repo-scoped token (`60..=3600` seconds) without caching it.
    pub async fn create_repo_token(
        &self,
        account_id: &str,
        namespace: &str,
        req: &CreateTokenRequest,
    ) -> Result<RepoToken, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let repo_name = validate_repo_name(&req.repo)?;
        let ttl = validate_token_ttl(req.ttl, None)?;
        let payload = json!({
            "repo": repo_name,
            "scope": req.scope.as_str(),
            "ttl": ttl,
        });
        let path = format!("/accounts/{acct}/artifacts/namespaces/{ns}/tokens");
        let (val, _) = self.call(Method::POST, &path, Some(&payload)).await?;
        let plaintext = Zeroizing::new(
            val.get("plaintext")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ArtifactsError::Network(String::from(
                        "Cloudflare Artifacts create_token response omitted plaintext",
                    ))
                })?
                .to_owned(),
        );
        let id = val.get("id").and_then(Value::as_str).map(ToOwned::to_owned);
        let expires_at = val.get("expires_at").and_then(Value::as_str).map(ToOwned::to_owned);
        Ok(RepoToken::new(
            id,
            ns.to_owned(),
            repo_name.to_owned(),
            req.scope,
            expires_at,
            plaintext,
        ))
    }

    /// Revokes a repo-scoped token by ID. Returns `Ok(false)` when already absent (`404`/`10200`).
    pub async fn revoke_repo_token(
        &self,
        account_id: &str,
        namespace: &str,
        token_id: &str,
    ) -> Result<bool, ArtifactsError> {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let clean_id = validate_token_id(token_id)?;
        let path = format!("/accounts/{acct}/artifacts/namespaces/{ns}/tokens/{clean_id}");
        let (status, answer) = self.send(Method::DELETE, &path, None, None).await?;
        let is_not_found =
            |a: &Value| a["success"] != true && has_code(api_errors(a), &[ERR_NOT_FOUND]);
        if status == 404
            || (matches!(status, 200 | 400) && answer.as_ref().is_some_and(is_not_found))
        {
            return Ok(false);
        }
        self.decode_envelope(status, answer, None).map(|_| true)
    }

    /// Validates inputs, gates repository creation behind [`ApprovalGate`], and calls `create_repo`
    /// only after explicit `true` confirmation.
    pub async fn create_repo_with_approval<F, Fut>(
        &self,
        gate: &ApprovalGate,
        on_prompt: F,
        account_id: &str,
        namespace: &str,
        req: &CreateRepoRequest,
    ) -> Result<CreatedRepo, ArtifactsError>
    where
        F: FnOnce(String) -> Fut,
        Fut: Future<Output = Result<(), String>>,
    {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let _ = validate_repo_name(&req.name)?;
        if let Some(ref branch) = req.default_branch
            && branch.trim().is_empty()
        {
            return Err(ArtifactsError::InvalidInput(String::from(
                "default_branch cannot be empty",
            )));
        }
        let summary = approval_summary_create_repo(acct, ns, req);
        let payload = serde_json::to_string_pretty(&summary).map_err(clean_input_err)?;
        let ticket = gate.open(payload);
        let label = ticket.label.clone();
        if let Err(err) = on_prompt(label.clone()).await {
            gate.cancel(&label);
            return Err(ArtifactsError::ApprovalDenied(self.clean_text(&err, None)));
        }
        let approved = ticket.receiver.await.unwrap_or(false);
        if !approved {
            return Err(ArtifactsError::ApprovalDenied(String::from(
                "Artifacts repository creation was declined or cancelled",
            )));
        }
        self.create_repo(acct, ns, req).await
    }

    /// Validates inputs and short-lived TTL, gates token minting behind [`ApprovalGate`], and calls
    /// `create_repo_token` only after explicit `true` confirmation.
    pub async fn create_token_with_approval<F, Fut>(
        &self,
        gate: &ApprovalGate,
        on_prompt: F,
        account_id: &str,
        namespace: &str,
        req: &CreateTokenRequest,
    ) -> Result<RepoToken, ArtifactsError>
    where
        F: FnOnce(String) -> Fut,
        Fut: Future<Output = Result<(), String>>,
    {
        let acct = validate_account_id(account_id).map_err(clean_input_err)?;
        let ns = validate_namespace_name(namespace)?;
        let _ = validate_repo_name(&req.repo)?;
        let _ = validate_token_ttl(req.ttl, None)?;
        let summary = approval_summary_create_token(acct, ns, req);
        let payload = serde_json::to_string_pretty(&summary).map_err(clean_input_err)?;
        let ticket = gate.open(payload);
        let label = ticket.label.clone();
        if let Err(err) = on_prompt(label.clone()).await {
            gate.cancel(&label);
            return Err(ArtifactsError::ApprovalDenied(self.clean_text(&err, None)));
        }
        let approved = ticket.receiver.await.unwrap_or(false);
        if !approved {
            return Err(ArtifactsError::ApprovalDenied(String::from(
                "Artifacts token issuance was declined or cancelled",
            )));
        }
        self.create_repo_token(acct, ns, req).await
    }
}

#[cfg(test)]
mod tests {
    use std::{
        net::Ipv4Addr,
        sync::{Arc, Mutex},
    };

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    const TEST_ACCOUNT: &str = "0123456789abcdef0123456789abcdef";
    const TEST_BEARER: &str = "cf-secret-bearer-token";

    #[derive(Clone)]
    struct RecordedRequest {
        method: String,
        target: String,
        body: String,
    }

    async fn mock_server(
        replies: Vec<(u16, String)>,
    ) -> (String, Arc<Mutex<Vec<RecordedRequest>>>, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let rec_clone = Arc::clone(&recorded);
        let handle = tokio::spawn(async move {
            for (status, body) in replies {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut header_end = None;
                let mut content_length = 0usize;
                loop {
                    let n = stream.read(&mut tmp).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if header_end.is_none()
                        && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        header_end = Some(pos + 4);
                        let headers = String::from_utf8_lossy(&buf[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_length = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    if let Some(end) = header_end
                        && buf.len() >= end + content_length
                    {
                        break;
                    }
                }
                let head_end = header_end.unwrap_or(buf.len());
                let head = String::from_utf8_lossy(&buf[..head_end]);
                let first = head.lines().next().unwrap_or("");
                let mut parts = first.split_whitespace();
                let method = parts.next().unwrap_or("").to_owned();
                let target = parts.next().unwrap_or("").to_owned();
                let req_body = String::from_utf8_lossy(&buf[head_end..]).to_string();
                rec_clone.lock().unwrap().push(RecordedRequest { method, target, body: req_body });
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(resp.as_bytes()).await.unwrap();
            }
        });
        (format!("http://{addr}"), recorded, handle)
    }

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    #[test]
    fn validators_and_billed_ops_enforce_free_tier_limits() {
        assert_eq!(validate_namespace_name("hero-vault").unwrap(), "hero-vault");
        assert!(validate_namespace_name("a").is_err());
        assert!(validate_namespace_name("-bad").is_err());
        assert!(validate_namespace_name("bad space").is_err());
        assert!(validate_namespace_name("bad/ns").is_err());
        assert!(validate_namespace_name(&"a".repeat(64)).is_err());

        assert_eq!(validate_repo_name("a").unwrap(), "a");
        assert_eq!(validate_repo_name("notes_v1.0-alpha").unwrap(), "notes_v1.0-alpha");
        assert!(validate_repo_name("").is_err());
        assert!(validate_repo_name(".hidden").is_err());
        assert!(validate_repo_name("dir/repo").is_err());
        assert!(validate_repo_name(&"r".repeat(256)).is_err());

        assert_eq!(validate_token_ttl(60, None).unwrap(), 60);
        assert_eq!(validate_token_ttl(900, None).unwrap(), 900);
        assert_eq!(validate_token_ttl(3600, None).unwrap(), 3600);
        assert!(validate_token_ttl(59, None).is_err());
        assert!(validate_token_ttl(3601, None).is_err());
        assert!(validate_token_ttl(900, Some(600)).is_err());
        assert!(validate_token_ttl(60, Some(7200)).is_err());

        assert_eq!(strip_token_expiry("tok_abc?expires=1760000000"), "tok_abc");
        assert_eq!(strip_token_expiry("raw-without-expiry"), "raw-without-expiry");

        let ops = calculate_billed_ops(&ArtifactsOpsInput {
            standard_ops: 2,
            content_reads: 101,
            token_ops: 6,
        })
        .unwrap();
        assert_eq!(ops, 6);

        let ok_budget = evaluate_budget(&ArtifactsBudgetInput {
            used_ops: 800,
            requested_ops: 100,
            repo_bytes: 20_000_000,
            account_bytes: 80_000_000,
            requested_storage_bytes: 5_000_000,
            push_bytes: Some(MAX_PUSH_BYTES),
            file_bytes: Some(MAX_FILE_BYTES),
            repo_count: Some(899),
            requested_repos: Some(1),
            ..Default::default()
        })
        .unwrap();
        assert!(ok_budget.allowed);
        assert_eq!(ok_budget.status, 200);

        let over_ops = enforce_budget(&ArtifactsBudgetInput {
            used_ops: 900,
            requested_ops: 1,
            ..Default::default()
        })
        .unwrap_err();
        assert!(
            matches!(over_ops, ArtifactsError::PlanLimit { metric: Some(ref m), .. } if m == "ops_per_day")
        );

        let over_file = evaluate_budget(&ArtifactsBudgetInput {
            file_bytes: Some(MAX_FILE_BYTES + 1),
            ..Default::default()
        })
        .unwrap();
        assert!(!over_file.allowed);
        assert_eq!(over_file.status, 429);
        assert_eq!(over_file.breached_metric, Some(ArtifactsBudgetMetric::FileBytes));

        let bad_cap = evaluate_budget(&ArtifactsBudgetInput {
            caps: ArtifactsBudgetCaps {
                ops_per_day: Some(FREE_OPS_PER_DAY_LIMIT + 1),
                ..Default::default()
            },
            ..Default::default()
        });
        assert!(matches!(bad_cap, Err(ArtifactsError::InvalidInput(_))));
    }

    #[test]
    fn namespace_repo_ensure_and_already_exists_work_against_mock_server() {
        run(async {
            let ns_missing = r#"{"result":null,"success":false,"errors":[{"code":10200,"message":"Namespace not found"}],"messages":[]}"#.to_owned();
            let ns_exists = r#"{"result":null,"success":false,"errors":[{"code":10201,"message":"Already exists"}],"messages":[]}"#.to_owned();
            let ns_ok = r#"{"result":{"namespace":"hero-vault","jurisdiction":"us"},"success":true,"errors":[],"messages":[]}"#.to_owned();
            let repo_missing = r#"{"result":null,"success":false,"errors":[{"code":10200,"message":"Repo not found"}],"messages":[]}"#.to_owned();
            let repo_created = r#"{"result":{"id":"repo_1","name":"notes","description":"Demo","default_branch":"main","remote":"https://acct.artifacts.cloudflare.net/git/hero-vault/notes.git","read_only":false,"token":"initial-tok-secret?expires=1760000000"},"success":true,"errors":[],"messages":[]}"#.to_owned();
            let repo_exists = r#"{"result":null,"success":false,"errors":[{"code":10201,"message":"Repo already exists"}],"messages":[]}"#.to_owned();
            let repo_get = r#"{"result":{"id":"repo_1","name":"notes","description":"Demo","default_branch":"main","remote":"https://acct.artifacts.cloudflare.net/git/hero-vault/notes.git","read_only":false},"success":true,"errors":[],"messages":[]}"#.to_owned();

            let (base, recorded, handle) = mock_server(vec![
                (404, ns_missing),
                (409, ns_exists),
                (200, ns_ok),
                (404, repo_missing.clone()),
                (201, repo_created),
                (404, repo_missing),
                (409, repo_exists),
                (200, repo_get),
            ])
            .await;

            let http = reqwest::Client::new();
            let api = ArtifactsApi::with_base(&http, &base, TEST_BEARER);

            let ns = api
                .ensure_namespace(TEST_ACCOUNT, "hero-vault", Some(Jurisdiction::Us))
                .await
                .unwrap();
            assert_eq!(ns.namespace.as_deref(), Some("hero-vault"));

            let req = CreateRepoRequest {
                name: String::from("notes"),
                description: Some(String::from("Demo")),
                default_branch: Some(String::from("main")),
                read_only: false,
            };
            let created = match api.ensure_repo(TEST_ACCOUNT, "hero-vault", &req).await.unwrap() {
                EnsureRepoOutcome::Created(c) => c,
                EnsureRepoOutcome::Existing(_) => panic!("expected Created"),
            };
            assert_eq!(created.repo().name, "notes");
            assert_eq!(created.initial_token().git_basic_password(), "initial-tok-secret");
            assert!(!format!("{created:?}").contains("initial-tok-secret"));

            let existing = api.ensure_repo(TEST_ACCOUNT, "hero-vault", &req).await.unwrap();
            assert!(matches!(existing, EnsureRepoOutcome::Existing(info) if info.name == "notes"));

            let calls = recorded.lock().unwrap().clone();
            assert_eq!(calls.len(), 8);
            assert_eq!(calls[1].method, "POST");
            assert_eq!(calls[1].target, format!("/accounts/{TEST_ACCOUNT}/artifacts/namespaces"));
            assert_eq!(
                calls[4].target,
                format!("/accounts/{TEST_ACCOUNT}/artifacts/namespaces/hero-vault/repos")
            );
            assert!(calls[4].body.contains(r#""name":"notes""#));
            handle.await.unwrap();
        });
    }

    #[test]
    fn tokens_approval_gate_redaction_and_error_mapping() {
        run(async {
            let tok_ok = r#"{"result":{"id":"tok_1","plaintext":"minted-xyz?expires=1760003600","scope":"write","expires_at":"2026-12-29T06:00:00Z"},"success":true,"errors":[],"messages":[]}"#.to_owned();
            let revoke_ok =
                r#"{"result":{"id":"tok_1"},"success":true,"errors":[],"messages":[]}"#.to_owned();
            let revoke_missing = r#"{"result":null,"success":false,"errors":[{"code":10200,"message":"Not found"}],"messages":[]}"#.to_owned();
            let ops_limit = format!(
                r#"{{"result":null,"success":false,"errors":[{{"code":10307,"message":"Daily ops exceeded for {TEST_BEARER}"}}],"messages":[]}}"#
            );
            let storage_limit = r#"{"result":null,"success":false,"errors":[{"code":10308,"message":"Storage exceeded"}],"messages":[]}"#.to_owned();
            let repo_limit = r#"{"result":null,"success":false,"errors":[{"code":10309,"message":"Repo count exceeded"}],"messages":[]}"#.to_owned();
            let no_scope = r#"{"result":null,"success":false,"errors":[{"code":10003,"message":"Missing scope"}],"messages":[]}"#.to_owned();

            let (base, recorded, handle) = mock_server(vec![
                (200, tok_ok),
                (200, revoke_ok),
                (404, revoke_missing),
                (429, ops_limit),
                (429, r#"{"result":null,"success":false,"errors":[{"code":10403,"message":"Rate limited"}],"messages":[]}"#.to_owned()),
                (400, storage_limit),
                (400, repo_limit),
                (403, no_scope),
            ])
            .await;

            let http = reqwest::Client::new();
            let mut api = ArtifactsApi::with_base(&http, &base, TEST_BEARER);
            api.retry = RetryPolicy { max_retries: 0, ..RetryPolicy::default() };

            // TTL out of bounds fails before hitting the server.
            let bad_ttl = CreateTokenRequest {
                repo: String::from("notes"),
                scope: TokenScope::Read,
                ttl: 7200,
            };
            assert!(matches!(
                api.create_repo_token(TEST_ACCOUNT, "hero-vault", &bad_ttl).await,
                Err(ArtifactsError::InvalidInput(_))
            ));

            // Declined Wax Seal approval makes zero HTTP calls.
            let gate = ApprovalGate::new();
            let good_req = CreateTokenRequest {
                repo: String::from("notes"),
                scope: TokenScope::Write,
                ttl: 900,
            };
            let denied = api
                .create_token_with_approval(
                    &gate,
                    |label| {
                        let g = &gate;
                        async move {
                            let view = g.view(&label).unwrap();
                            assert!(view.payload.contains("artifacts_create_token"));
                            assert!(g.answer_with_digest(&label, false, ""));
                            Ok(())
                        }
                    },
                    TEST_ACCOUNT,
                    "hero-vault",
                    &good_req,
                )
                .await;
            assert!(matches!(denied, Err(ArtifactsError::ApprovalDenied(_))));
            assert_eq!(recorded.lock().unwrap().len(), 0);

            // Approved Wax Seal call mints token, redacts Debug, omits plaintext in summary.
            let token = api
                .create_token_with_approval(
                    &gate,
                    |label| {
                        let g = &gate;
                        async move {
                            let view = g.view(&label).unwrap();
                            assert!(g.answer_with_digest(&label, true, &view.digest));
                            Ok(())
                        }
                    },
                    TEST_ACCOUNT,
                    "hero-vault",
                    &good_req,
                )
                .await
                .unwrap();
            assert_eq!(token.plaintext(), "minted-xyz?expires=1760003600");
            assert_eq!(token.git_basic_password(), "minted-xyz");
            assert!(!format!("{token:?}").contains("minted-xyz"));
            let summary_json = serde_json::to_string(&token.summary()).unwrap();
            assert!(!summary_json.contains("minted-xyz"));

            assert!(api.revoke_repo_token(TEST_ACCOUNT, "hero-vault", "tok_1").await.unwrap());
            assert!(!api.revoke_repo_token(TEST_ACCOUNT, "hero-vault", "tok_1").await.unwrap());

            // Verify cap, rate-limit, scope errors and bearer scrubbing.
            let e_ops =
                api.list_repos(TEST_ACCOUNT, "hero-vault", Some(10), None).await.unwrap_err();
            assert!(matches!(
                e_ops,
                ArtifactsError::PlanLimit { metric: Some(ref m), ref detail }
                    if m == "ops_per_day" && !detail.contains(TEST_BEARER)
            ));

            let e_rate =
                api.list_repos(TEST_ACCOUNT, "hero-vault", Some(10), None).await.unwrap_err();
            assert!(matches!(e_rate, ArtifactsError::RateLimited(_)));

            let repo_req = CreateRepoRequest {
                name: String::from("notes"),
                description: None,
                default_branch: None,
                read_only: false,
            };
            let e_stor = api.create_repo(TEST_ACCOUNT, "hero-vault", &repo_req).await.unwrap_err();
            assert!(
                matches!(e_stor, ArtifactsError::PlanLimit { metric: Some(ref m), .. } if m == "storage_bytes")
            );

            let e_count = api.create_repo(TEST_ACCOUNT, "hero-vault", &repo_req).await.unwrap_err();
            assert!(
                matches!(e_count, ArtifactsError::PlanLimit { metric: Some(ref m), .. } if m == "repo_count")
            );

            let e_scope = api.list_repos(TEST_ACCOUNT, "hero-vault", None, None).await.unwrap_err();
            assert!(matches!(e_scope, ArtifactsError::InsufficientScope(_)));

            handle.await.unwrap();
        });
    }
}
