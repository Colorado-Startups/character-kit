//! Hugging Face OAuth helpers, ZeroGPU eligibility checks, gated-model verification, and Space
//! creation/upload API client with Wax Seal approval gating.
//!
//! Pure Rust with zero Tauri dependencies. Reuses [`crate::oauth::Flow`] (PKCE S256) and keeps
//! tokens strictly in native memory: [`HfApi`] redacts its bearer in `Debug`, and every error or
//! diagnostic string passes through [`scrub_hf_text`].
//!
//! Callers must supply a [`reqwest::Client`] built with `redirect(reqwest::redirect::Policy::none())`
//! so Hugging Face Bearer tokens are never forwarded across HTTP redirects to third-party origins.

use std::{
    collections::HashSet,
    fmt,
    future::Future,
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{approval::ApprovalGate, bundle::sha256_hex, cloudflare::scrub, oauth};

/// Canonical Hugging Face Hub base URL.
pub const HUB_BASE: &str = "https://huggingface.co";
/// Default User-Agent header sent to Hugging Face API endpoints.
pub const USER_AGENT: &str = "character-kit-core/1.0";
/// Minimum account age in days for free personal accounts to host ZeroGPU Spaces.
pub const MIN_FREE_ACCOUNT_AGE_DAYS: u64 = 30;
/// Maximum ZeroGPU Spaces allowed on eligible free personal accounts.
pub const FREE_MAX_ZEROGPU_SPACES: u8 = 2;
/// Maximum ZeroGPU Spaces allowed on PRO accounts.
pub const PRO_MAX_ZEROGPU_SPACES: u8 = 10;
/// Daily ZeroGPU quota multiplier for PRO accounts vs free accounts.
pub const PRO_QUOTA_MULTIPLIER: u8 = 8;
/// Hugging Face API hardware identifier for ZeroGPU (NVIDIA RTX Pro 6000 Blackwell slices).
pub const ZEROGPU_HARDWARE: &str = "zero-a10g";
/// Hugging Face API hardware identifier for basic free CPU Spaces.
pub const CPU_BASIC_HARDWARE: &str = "cpu-basic";
/// Required Space SDK for ZeroGPU.
pub const GRADIO_SDK: &str = "gradio";
/// Maximum models checked in one [`HfApi::check_gated_models`] call.
pub const MAX_GATED_CHECK_MODELS: usize = 32;
/// Maximum files permitted in one Space upload commit.
pub const MAX_UPLOAD_FILES: usize = 64;
/// Maximum size in bytes of a single inline Space upload file (2 MiB).
pub const MAX_UPLOAD_FILE_BYTES: usize = 2 * 1024 * 1024;
/// Maximum aggregate size in bytes of one inline Space upload commit (8 MiB).
pub const MAX_UPLOAD_TOTAL_BYTES: usize = 8 * 1024 * 1024;

/// Earliest plausible Hugging Face MongoDB ObjectId timestamp (2016-01-01T00:00:00Z).
const MIN_OBJECT_ID_UNIX_SECS: u64 = 1_451_606_400;
const SECS_PER_DAY: u64 = 86_400;
const MAX_HTTP_BODY: usize = 2 * 1024 * 1024;

/// The 15 model-weight file extensions blocked from Space commits and Git repositories
/// (matches `policy/index.mjs` `MODEL_WEIGHT_EXTENSIONS`).
pub const BLOCKED_MODEL_WEIGHT_EXTENSIONS: &[&str] = &[
    ".safetensors",
    ".ckpt",
    ".pt",
    ".pth",
    ".bin",
    ".gguf",
    ".onnx",
    ".engine",
    ".trt",
    ".sft",
    ".pkl",
    ".h5",
    ".tflite",
    ".mlmodel",
    ".mlpackage",
];

/// Why a Hugging Face validation, approval, or API operation failed.
/// Every `detail` string is scrubbed of bearer tokens and `hf_...` token patterns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum HfError {
    InvalidInput(String),
    NotAuthenticated,
    Expired,
    Forbidden(String),
    NotFound(String),
    AlreadyExists(String),
    RateLimited(String),
    ApprovalDenied(String),
    Network(String),
    Refused(String),
}

impl fmt::Display for HfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(msg)
            | Self::Forbidden(msg)
            | Self::NotFound(msg)
            | Self::AlreadyExists(msg)
            | Self::RateLimited(msg)
            | Self::ApprovalDenied(msg)
            | Self::Network(msg)
            | Self::Refused(msg) => f.write_str(msg),
            Self::NotAuthenticated => f.write_str("Connect Hugging Face first"),
            Self::Expired => f.write_str("Hugging Face session expired; reconnect and try again"),
        }
    }
}

impl std::error::Error for HfError {}

/// Scrubs both `bearer` and any `hf_[A-Za-z0-9]{8,}` token patterns from `raw`.
pub fn scrub_hf_text(raw: &str, bearer: &str) -> String {
    let stage1 = scrub(raw, bearer);
    redact_hf_token_patterns(&stage1)
}

fn redact_hf_token_patterns(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 3 <= bytes.len() && &bytes[i..i + 3] == b"hf_" {
            let boundary_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if boundary_ok {
                let mut j = i + 3;
                while j < bytes.len() && bytes[j].is_ascii_alphanumeric() {
                    j += 1;
                }
                if j - (i + 3) >= 8 {
                    out.push_str("hf_...");
                    i = j;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Returns `true` when `content` contains the active `bearer` or an `hf_[A-Za-z0-9]{20,}` token.
pub fn contains_hf_token(content: &str, bearer: &str) -> bool {
    if !bearer.is_empty() && content.contains(bearer) {
        return true;
    }
    let bytes = content.as_bytes();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if &bytes[i..i + 3] == b"hf_" {
            let boundary_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if boundary_ok {
                let mut j = i + 3;
                while j < bytes.len() && bytes[j].is_ascii_alphanumeric() {
                    j += 1;
                }
                if j - (i + 3) >= 20 {
                    return true;
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }
    false
}

/// Validates a single Hugging Face owner or repository name segment.
pub fn validate_repo_segment(raw: &str, label: &str) -> Result<String, HfError> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean.len() > 96
        || clean == "."
        || clean == ".."
        || clean.contains("..")
        || clean.starts_with('-')
        || clean.starts_with('.')
        || clean.ends_with('-')
        || clean.ends_with('.')
        || !clean.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(HfError::InvalidInput(format!("Invalid Hugging Face {label}")));
    }
    Ok(clean.to_owned())
}

/// Validates a `namespace/repo` identifier and returns `(namespace, repo)`.
pub fn validate_repo_id(raw: &str) -> Result<(String, String), HfError> {
    let clean = raw.trim();
    let Some((owner, repo)) = clean.split_once('/') else {
        return Err(HfError::InvalidInput(String::from(
            "Hugging Face repository ID must use owner/name format",
        )));
    };
    if repo.contains('/') {
        return Err(HfError::InvalidInput(String::from(
            "Hugging Face repository ID must contain exactly one '/'",
        )));
    }
    Ok((validate_repo_segment(owner, "owner")?, validate_repo_segment(repo, "repository name")?))
}

/// Validates a Hugging Face Space repository name (single segment, no slash).
pub fn validate_space_name(raw: &str) -> Result<String, HfError> {
    validate_repo_segment(raw, "Space name")
}

/// Validates a Hugging Face organization name.
pub fn validate_org_name(raw: &str) -> Result<String, HfError> {
    validate_repo_segment(raw, "organization name")
}

/// Validates a Git revision / branch name for Space commits.
pub fn validate_revision(raw: &str) -> Result<String, HfError> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean.len() > 128
        || clean.contains("..")
        || clean.starts_with('/')
        || clean.ends_with('/')
        || !clean
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'))
    {
        return Err(HfError::InvalidInput(String::from("Invalid Hugging Face revision name")));
    }
    Ok(clean.to_owned())
}

/// Validates a relative Space file path and rejects blocked model-weight extensions.
pub fn validate_upload_path(raw: &str) -> Result<String, HfError> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean.len() > 256
        || clean.starts_with('/')
        || clean.ends_with('/')
        || clean.contains('\\')
        || clean.chars().any(char::is_control)
    {
        return Err(HfError::InvalidInput(String::from("Invalid Space file path")));
    }
    for segment in clean.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment == ".git" {
            return Err(HfError::InvalidInput(String::from("Invalid Space file path segment")));
        }
    }
    let lower = clean.to_ascii_lowercase();
    if let Some(ext) = BLOCKED_MODEL_WEIGHT_EXTENSIONS.iter().find(|ext| lower.ends_with(*ext)) {
        return Err(HfError::InvalidInput(format!(
            "Model weight file extension {ext} cannot be uploaded to a Space repository"
        )));
    }
    Ok(clean.to_owned())
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

/// Howard Hinnant's civil-from-days inverse: days since 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parses an RFC 3339 timestamp (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|[+-]HH:MM)`) into Unix seconds.
pub fn parse_rfc3339_unix_secs(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.len() < 20 || !s.is_ascii() {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || !(bytes[10] == b'T' || bytes[10] == b't' || bytes[10] == b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: u32 = s[11..13].parse().ok()?;
    let minute: u32 = s[14..16].parse().ok()?;
    let second: u32 = s[17..19].parse().ok()?;
    if !(1..=12).contains(&month)
        || day == 0
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(after_dot) = rest.strip_prefix('.') {
        let frac_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        if frac_len == 0 {
            return None;
        }
        rest = &after_dot[frac_len..];
    }
    let offset_secs: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && rest.as_bytes()[3] == b':' {
        let sign = match rest.as_bytes()[0] {
            b'+' => 1_i64,
            b'-' => -1_i64,
            _ => return None,
        };
        let oh: i64 = rest[1..3].parse().ok()?;
        let om: i64 = rest[4..6].parse().ok()?;
        if oh > 23 || om > 59 {
            return None;
        }
        sign * (oh * 3600 + om * 60)
    } else {
        return None;
    };
    let days = days_from_civil(year, month, day);
    let secs = days
        .checked_mul(SECS_PER_DAY as i64)?
        .checked_add(i64::from(hour) * 3600 + i64::from(minute) * 60 + i64::from(second))?
        .checked_sub(offset_secs)?;
    u64::try_from(secs).ok()
}

/// Extracts the creation timestamp encoded in the first 4 bytes of a 24-hex MongoDB ObjectId.
pub fn parse_object_id_unix_secs(id: &str) -> Option<u64> {
    let clean = id.trim();
    if clean.len() != 24 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let ts = u64::from(u32::from_str_radix(&clean[0..8], 16).ok()?);
    (ts >= MIN_OBJECT_ID_UNIX_SECS).then_some(ts)
}

fn now_unix_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

/// Account eligibility tier for hosting Hugging Face ZeroGPU Spaces.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ZeroGpuTier {
    Pro,
    Free,
    Ineligible,
}

/// Specific reason a non-PRO account cannot currently host a ZeroGPU Space.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ZeroGpuIneligibilityReason {
    EmailUnverified,
    AccountTooNew {
        #[serde(rename = "accountAgeDays")]
        account_age_days: u64,
        #[serde(rename = "requiredDays")]
        required_days: u64,
    },
    AccountAgeUnknown,
}

/// ZeroGPU hosting eligibility calculated from Hugging Face `whoami-v2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZeroGpuEligibility {
    pub eligible: bool,
    pub tier: ZeroGpuTier,
    pub max_zerogpu_spaces: u8,
    pub quota_multiplier: u8,
    pub account_age_days: Option<u64>,
    pub reasons: Vec<ZeroGpuIneligibilityReason>,
}

/// Evaluates ZeroGPU hosting eligibility from account subscription, email verification, and age.
///
/// PRO accounts are always eligible (10 ZeroGPU Spaces, 8x daily quota).
/// Free personal accounts require verified email and account age >= 30 days (2 Spaces, 1x quota).
pub fn evaluate_zerogpu_eligibility(
    is_pro: bool,
    email_verified: Option<bool>,
    created_at_unix: Option<u64>,
    now_unix: u64,
) -> ZeroGpuEligibility {
    let account_age_days = created_at_unix.map(|ts| now_unix.saturating_sub(ts) / SECS_PER_DAY);
    if is_pro {
        return ZeroGpuEligibility {
            eligible: true,
            tier: ZeroGpuTier::Pro,
            max_zerogpu_spaces: PRO_MAX_ZEROGPU_SPACES,
            quota_multiplier: PRO_QUOTA_MULTIPLIER,
            account_age_days,
            reasons: Vec::new(),
        };
    }

    let mut reasons = Vec::new();
    if email_verified != Some(true) {
        reasons.push(ZeroGpuIneligibilityReason::EmailUnverified);
    }
    match created_at_unix {
        Some(ts) => {
            let age_secs = now_unix.saturating_sub(ts);
            if age_secs < MIN_FREE_ACCOUNT_AGE_DAYS * SECS_PER_DAY {
                reasons.push(ZeroGpuIneligibilityReason::AccountTooNew {
                    account_age_days: age_secs / SECS_PER_DAY,
                    required_days: MIN_FREE_ACCOUNT_AGE_DAYS,
                });
            }
        }
        None => reasons.push(ZeroGpuIneligibilityReason::AccountAgeUnknown),
    }

    if reasons.is_empty() {
        ZeroGpuEligibility {
            eligible: true,
            tier: ZeroGpuTier::Free,
            max_zerogpu_spaces: FREE_MAX_ZEROGPU_SPACES,
            quota_multiplier: 1,
            account_age_days,
            reasons,
        }
    } else {
        ZeroGpuEligibility {
            eligible: false,
            tier: ZeroGpuTier::Ineligible,
            max_zerogpu_spaces: 0,
            quota_multiplier: 0,
            account_age_days,
            reasons,
        }
    }
}

/// Organization membership summary returned inside [`HfWhoami`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HfOrgMembership {
    pub name: String,
    pub fullname: Option<String>,
    pub role: Option<String>,
}

/// Web-safe account summary from `GET /api/whoami-v2` (contains zero token material).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HfWhoami {
    pub id: String,
    pub username: String,
    pub fullname: Option<String>,
    pub is_pro: bool,
    pub email_verified: Option<bool>,
    pub can_pay: Option<bool>,
    pub created_at_unix: Option<u64>,
    pub eligibility: ZeroGpuEligibility,
    pub orgs: Vec<HfOrgMembership>,
}

/// Status of a Hugging Face model repository access check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GatedModelStatus {
    Accessible,
    GatedApprovalRequired,
    NotFound,
    Unauthorized,
}

/// Result of checking whether the authenticated account can read one model repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatedModelCheck {
    pub model_id: String,
    pub gated: bool,
    pub access_granted: bool,
    pub status: GatedModelStatus,
    pub accept_url: Option<String>,
}

/// Target Hugging Face Space hardware tier.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SpaceHardware {
    #[default]
    ZeroGpu,
    CpuBasic,
}

impl SpaceHardware {
    /// Returns the Hugging Face Hub API hardware identifier string.
    pub const fn as_api_str(self) -> &'static str {
        match self {
            Self::ZeroGpu => ZEROGPU_HARDWARE,
            Self::CpuBasic => CPU_BASIC_HARDWARE,
        }
    }
}

const fn default_private_true() -> bool {
    true
}

fn default_gradio_sdk() -> String {
    String::from(GRADIO_SDK)
}

fn default_main_revision() -> String {
    String::from("main")
}

/// Request payload for `hf_create_space`. Defaults to private Gradio ZeroGPU Space.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSpaceRequest {
    pub name: String,
    #[serde(default)]
    pub organization: Option<String>,
    #[serde(default = "default_private_true")]
    pub private: bool,
    #[serde(default)]
    pub hardware: SpaceHardware,
    #[serde(default = "default_gradio_sdk")]
    pub sdk: String,
    #[serde(default)]
    pub exist_ok: bool,
}

/// Result returned by `hf_create_space`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedSpace {
    pub repo_id: String,
    pub url: String,
    pub private: bool,
    pub sdk: String,
    pub hardware: SpaceHardware,
    pub already_existed: bool,
}

/// Live metadata for an existing Hugging Face Space (`GET /api/spaces/{id}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceInfo {
    pub repo_id: String,
    pub private: bool,
    pub sdk: Option<String>,
}

/// One text file committed to a Hugging Face Space repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceFile {
    pub path: String,
    pub content: String,
}

/// Request payload for `hf_upload_space`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadSpaceRequest {
    pub repo_id: String,
    #[serde(default = "default_main_revision")]
    pub revision: String,
    pub commit_message: String,
    pub files: Vec<SpaceFile>,
    #[serde(default)]
    pub dry_run: bool,
}

/// Result returned by `hf_upload_space` (or simulated dry-run).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadedSpaceCommit {
    pub repo_id: String,
    pub revision: String,
    pub commit_oid: Option<String>,
    pub commit_url: Option<String>,
    pub file_count: usize,
    pub file_paths: Vec<String>,
    pub total_bytes: usize,
    pub dry_run: bool,
}

/// Validates a [`CreateSpaceRequest`] before approval or network calls.
pub fn validate_create_space_request(
    req: &CreateSpaceRequest,
) -> Result<(String, Option<String>, String), HfError> {
    let name = validate_space_name(&req.name)?;
    let org = req
        .organization
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(validate_org_name)
        .transpose()?;
    let sdk = req.sdk.trim().to_ascii_lowercase();
    if sdk.is_empty() {
        return Err(HfError::InvalidInput(String::from("Space SDK cannot be empty")));
    }
    if req.hardware == SpaceHardware::ZeroGpu && sdk != GRADIO_SDK {
        return Err(HfError::InvalidInput(String::from("ZeroGPU Spaces require sdk 'gradio'")));
    }
    Ok((name, org, sdk))
}

/// Validates an [`UploadSpaceRequest`] (paths, sizes, duplicates, blocked weights, and token leaks).
pub fn validate_upload_space_request(
    req: &UploadSpaceRequest,
    bearer: &str,
) -> Result<(String, String, String, Vec<SpaceFile>, usize), HfError> {
    let (owner, repo) = validate_repo_id(&req.repo_id)?;
    let repo_id = format!("{owner}/{repo}");
    let revision = validate_revision(&req.revision)?;
    let message = req.commit_message.trim();
    if message.is_empty() || message.len() > 256 {
        return Err(HfError::InvalidInput(String::from(
            "Commit message must be between 1 and 256 characters",
        )));
    }
    if contains_hf_token(message, bearer) {
        return Err(HfError::InvalidInput(String::from(
            "Commit message must not contain a Hugging Face token",
        )));
    }
    if req.files.is_empty() {
        return Err(HfError::InvalidInput(String::from(
            "Space upload must include at least one file",
        )));
    }
    if req.files.len() > MAX_UPLOAD_FILES {
        return Err(HfError::InvalidInput(format!(
            "Space upload exceeds maximum of {MAX_UPLOAD_FILES} files"
        )));
    }

    let mut seen = HashSet::new();
    let mut cleaned = Vec::with_capacity(req.files.len());
    let mut total_bytes = 0usize;
    for file in &req.files {
        let path = validate_upload_path(&file.path)?;
        if !seen.insert(path.clone()) {
            return Err(HfError::InvalidInput(format!("Duplicate Space file path: {path}")));
        }
        let byte_len = file.content.len();
        if byte_len > MAX_UPLOAD_FILE_BYTES {
            return Err(HfError::InvalidInput(format!(
                "File {path} exceeds {MAX_UPLOAD_FILE_BYTES} byte inline limit"
            )));
        }
        if contains_hf_token(&file.content, bearer) {
            return Err(HfError::InvalidInput(format!(
                "File {path} appears to contain a Hugging Face token; remove it before uploading"
            )));
        }
        total_bytes = total_bytes.saturating_add(byte_len);
        if total_bytes > MAX_UPLOAD_TOTAL_BYTES {
            return Err(HfError::InvalidInput(format!(
                "Space upload exceeds {MAX_UPLOAD_TOTAL_BYTES} byte total limit"
            )));
        }
        cleaned.push(SpaceFile { path, content: file.content.clone() });
    }
    cleaned.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((repo_id, revision, message.to_owned(), cleaned, total_bytes))
}

/// Computes a deterministic SHA-256 hex digest over sorted `(path, content)` file pairs.
pub fn files_manifest_sha256(files: &[SpaceFile]) -> String {
    let mut sorted: Vec<(&str, &[u8])> =
        files.iter().map(|f| (f.path.trim(), f.content.as_bytes())).collect();
    sorted.sort_by(|a, b| a.0.cmp(b.0));

    let mut hasher = Sha256::new();
    for (path, bytes) in sorted {
        hasher.update((path.len() as u64).to_le_bytes());
        hasher.update(path.as_bytes());
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(bytes);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Builds a web-safe Wax Seal approval JSON summary for creating a Hugging Face Space.
pub fn approval_summary_create_space(req: &CreateSpaceRequest) -> Value {
    let mut warnings: Vec<&str> = Vec::new();
    if !req.private {
        warnings.push("Space visibility is public: anyone on the internet can view the Space.");
    }
    json!({
        "action": "hf_create_space",
        "name": req.name.trim(),
        "organization": req.organization.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "private": req.private,
        "sdk": req.sdk.trim().to_ascii_lowercase(),
        "hardware": req.hardware.as_api_str(),
        "existOk": req.exist_ok,
        "warnings": warnings,
    })
}

/// Builds a web-safe Wax Seal approval JSON summary for uploading files to a Hugging Face Space.
pub fn approval_summary_upload_space(req: &UploadSpaceRequest) -> Value {
    approval_summary_upload_space_with_visibility(req, None)
}

/// Builds a Wax Seal approval JSON summary including live target Space visibility when known.
pub fn approval_summary_upload_space_with_visibility(
    req: &UploadSpaceRequest,
    space_private: Option<bool>,
) -> Value {
    let mut file_paths: Vec<String> = req.files.iter().map(|f| f.path.trim().to_owned()).collect();
    file_paths.sort();
    let total_bytes: usize = req.files.iter().map(|f| f.content.len()).sum();
    let files_sha256 = files_manifest_sha256(&req.files);
    let mut warnings: Vec<&str> = Vec::new();
    if space_private == Some(false) {
        warnings.push("Target Space is public: uploaded files will be publicly visible.");
    }
    json!({
        "action": "hf_upload_space",
        "repoId": req.repo_id.trim(),
        "revision": req.revision.trim(),
        "private": space_private,
        "commitMessage": req.commit_message.trim(),
        "fileCount": file_paths.len(),
        "filePaths": file_paths,
        "totalBytes": total_bytes,
        "filesSha256": files_sha256,
        "dryRun": req.dry_run,
        "warnings": warnings,
    })
}

/// Serializes an approval summary deterministically and returns `(pretty_json, sha256_hex)`.
pub fn approval_payload_digest(summary: &Value) -> Result<(String, String), HfError> {
    let pretty =
        serde_json::to_string_pretty(summary).map_err(|e| HfError::InvalidInput(e.to_string()))?;
    let digest = sha256_hex(pretty.as_bytes());
    Ok((pretty, digest))
}

/// Encodes a commit header and files as Hugging Face Hub `application/x-ndjson`.
pub fn build_upload_ndjson(commit_message: &str, files: &[SpaceFile]) -> Result<String, HfError> {
    let mut out = String::new();
    let header = json!({
        "key": "header",
        "value": { "summary": commit_message },
    });
    out.push_str(
        &serde_json::to_string(&header).map_err(|e| HfError::InvalidInput(e.to_string()))?,
    );
    out.push('\n');

    for file in files {
        let line = json!({
            "key": "file",
            "value": {
                "path": file.path,
                "encoding": "base64",
                "content": STANDARD.encode(file.content.as_bytes()),
            },
        });
        out.push_str(
            &serde_json::to_string(&line).map_err(|e| HfError::InvalidInput(e.to_string()))?,
        );
        out.push('\n');
    }
    Ok(out)
}

/// Returns Hugging Face's public PKCE OAuth provider definition for `client_id`.
pub fn oauth_provider(client_id: impl Into<String>) -> oauth::Provider {
    oauth::Provider::huggingface(client_id)
}

/// Starts a loopback PKCE S256 Hugging Face sign-in flow reusing [`oauth::Flow::begin`].
pub async fn hf_connect_begin(
    provider: oauth::Provider,
    app_name: impl Into<String>,
) -> Result<oauth::Flow, oauth::ConnectError> {
    oauth::Flow::begin(provider, app_name).await
}

fn is_repo_gated(val: &Value) -> bool {
    match val.get("gated") {
        Some(Value::Bool(flag)) => *flag,
        Some(Value::String(mode)) => {
            let clean = mode.trim().to_ascii_lowercase();
            !clean.is_empty() && clean != "false"
        }
        _ => false,
    }
}

fn parse_whoami_value(val: &Value, now_unix: u64) -> Result<HfWhoami, HfError> {
    let id = val.get("id").and_then(Value::as_str).unwrap_or("").trim().to_owned();
    let username = val
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| HfError::Network(String::from("whoami-v2 response omitted username")))?
        .trim()
        .to_owned();
    let fullname = val
        .get("fullname")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let is_pro = val.get("isPro").and_then(Value::as_bool).unwrap_or(false);
    let email_verified = val.get("emailVerified").and_then(Value::as_bool);
    let can_pay = val.get("canPay").and_then(Value::as_bool);

    // Strictly use top-level account creation fields or the ObjectId timestamp.
    // Never read `auth.accessToken.createdAt`, which records the token age rather than account age.
    let created_at_unix = val
        .get("createdAt")
        .or_else(|| val.get("created_at"))
        .and_then(Value::as_str)
        .and_then(parse_rfc3339_unix_secs)
        .or_else(|| parse_object_id_unix_secs(&id));

    let eligibility =
        evaluate_zerogpu_eligibility(is_pro, email_verified, created_at_unix, now_unix);
    let orgs = val
        .get("orgs")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get("name").and_then(Value::as_str)?.trim();
                    if name.is_empty() {
                        return None;
                    }
                    Some(HfOrgMembership {
                        name: name.to_owned(),
                        fullname: item
                            .get("fullname")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToOwned::to_owned),
                        role: item
                            .get("role")
                            .or_else(|| item.get("roleInOrg"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToOwned::to_owned),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(HfWhoami {
        id,
        username,
        fullname,
        is_pro,
        email_verified,
        can_pay,
        created_at_unix,
        eligibility,
        orgs,
    })
}

async fn read_bounded_body(mut resp: reqwest::Response, bearer: &str) -> Result<String, HfError> {
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| HfError::Network(scrub_hf_text(&e.without_url().to_string(), bearer)))?
    {
        let remaining = MAX_HTTP_BODY.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Hugging Face Hub REST API client holding a caller-borrowed bearer token.
///
/// `Debug` redacts `bearer` so credentials never leak into logs. Callers should pass a
/// [`reqwest::Client`] configured with `redirect(reqwest::redirect::Policy::none())`.
pub struct HfApi<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    bearer: &'a str,
}

impl fmt::Debug for HfApi<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HfApi").field("base", &self.base).field("bearer", &"[redacted]").finish()
    }
}

impl<'a> HfApi<'a> {
    /// Creates a client targeting [`HUB_BASE`].
    pub fn new(http: &'a reqwest::Client, bearer: &'a str) -> Self {
        Self::with_base(http, HUB_BASE, bearer)
    }

    /// Creates a client targeting `base` (for local mock servers in unit tests).
    pub fn with_base(http: &'a reqwest::Client, base: &'a str, bearer: &'a str) -> Self {
        Self { http, base: base.trim_end_matches('/'), bearer }
    }

    fn clean_text(&self, raw: &str) -> String {
        scrub_hf_text(raw, self.bearer)
    }

    fn map_http_error(&self, status: u16, body: &str) -> HfError {
        let extracted = serde_json::from_str::<Value>(body)
            .ok()
            .and_then(|v| {
                v.get("error")
                    .or_else(|| v.get("message"))
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let trimmed = body.trim();
                if trimmed.is_empty() { format!("HTTP {status}") } else { trimmed.to_owned() }
            });
        let detail = self.clean_text(&extracted);
        match status {
            401 => HfError::Expired,
            403 => HfError::Forbidden(detail),
            404 => HfError::NotFound(detail),
            409 => HfError::AlreadyExists(detail),
            429 => HfError::RateLimited(detail),
            400..=499 => HfError::Refused(detail),
            _ => HfError::Network(detail),
        }
    }

    async fn wait_for_approval<F, Fut>(
        &self,
        gate: &ApprovalGate,
        on_prompt: F,
        summary: &Value,
        denied_message: &str,
    ) -> Result<(), HfError>
    where
        F: FnOnce(String) -> Fut,
        Fut: Future<Output = Result<(), String>>,
    {
        let (payload, _digest) = approval_payload_digest(summary)?;
        let ticket = gate.open(payload);
        let label = ticket.label.clone();
        if let Err(err) = on_prompt(label.clone()).await {
            gate.cancel(&label);
            return Err(HfError::ApprovalDenied(self.clean_text(&err)));
        }
        let approved = ticket.receiver.await.unwrap_or(false);
        if !approved {
            return Err(HfError::ApprovalDenied(String::from(denied_message)));
        }
        Ok(())
    }

    /// Calls `GET /api/whoami-v2` and evaluates ZeroGPU eligibility against the current clock.
    pub async fn whoami(&self) -> Result<HfWhoami, HfError> {
        self.whoami_at(now_unix_secs()).await
    }

    /// Calls `GET /api/whoami-v2` and evaluates ZeroGPU eligibility against `now_unix`.
    pub async fn whoami_at(&self, now_unix: u64) -> Result<HfWhoami, HfError> {
        let url = format!("{}/api/whoami-v2", self.base);
        let resp = self
            .http
            .get(&url)
            .header("user-agent", USER_AGENT)
            .bearer_auth(self.bearer)
            .send()
            .await
            .map_err(|e| HfError::Network(self.clean_text(&e.without_url().to_string())))?;
        let status = resp.status().as_u16();
        let body = read_bounded_body(resp, self.bearer).await?;
        if !(200..300).contains(&status) {
            return Err(self.map_http_error(status, &body));
        }
        let val: Value = serde_json::from_str(&body).map_err(|_| {
            HfError::Network(format!("Unreadable whoami-v2 response (HTTP {status})"))
        })?;
        parse_whoami_value(&val, now_unix)
    }

    async fn probe_gated_access(&self, owner: &str, repo: &str) -> Result<u16, HfError> {
        for filename in [".gitattributes", "README.md"] {
            let url = format!("{}/{owner}/{repo}/resolve/main/{filename}", self.base);
            let resp = self
                .http
                .head(&url)
                .header("user-agent", USER_AGENT)
                .bearer_auth(self.bearer)
                .send()
                .await
                .map_err(|e| HfError::Network(self.clean_text(&e.without_url().to_string())))?;
            let status = resp.status().as_u16();
            if status == 404 && filename == ".gitattributes" {
                continue;
            }
            return Ok(status);
        }
        Ok(404)
    }

    /// Follows up to 3 bounded same-origin redirects on GET requests without leaking Bearer tokens
    /// to external origins. Returns `(final_url, status, body)`.
    async fn get_same_origin(&self, initial_url: &str) -> Result<(url::Url, u16, String), HfError> {
        const MAX_REDIRECTS: usize = 3;
        let base_url = url::Url::parse(self.base)
            .map_err(|_| HfError::InvalidInput(String::from("Invalid Hugging Face base URL")))?;
        let base_origin = base_url.origin();
        let mut current = url::Url::parse(initial_url)
            .map_err(|_| HfError::InvalidInput(String::from("Invalid Hugging Face request URL")))?;
        if current.origin() != base_origin {
            return Err(HfError::Refused(String::from("Cross-origin request blocked")));
        }

        for hop in 0..=MAX_REDIRECTS {
            let resp = self
                .http
                .get(current.as_str())
                .header("user-agent", USER_AGENT)
                .bearer_auth(self.bearer)
                .send()
                .await
                .map_err(|e| HfError::Network(self.clean_text(&e.without_url().to_string())))?;
            let status = resp.status().as_u16();
            if matches!(status, 301 | 302 | 307 | 308) {
                if hop == MAX_REDIRECTS {
                    return Err(HfError::Network(String::from("Too many same-origin redirects")));
                }
                let loc = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| {
                        HfError::Network(format!("Redirect HTTP {status} missing Location header"))
                    })?;
                let next = base_url.join(loc).map_err(|_| {
                    HfError::Network(format!("Redirect HTTP {status} had invalid Location"))
                })?;
                if next.origin() != base_origin {
                    return Err(HfError::Refused(String::from("Cross-origin redirect blocked")));
                }
                current = next;
                continue;
            }
            let body = read_bounded_body(resp, self.bearer).await?;
            return Ok((current, status, body));
        }
        Err(HfError::Network(String::from("Too many same-origin redirects")))
    }

    /// Reads live Space metadata (`GET /api/spaces/{owner}/{repo}`) including actual visibility.
    pub async fn space_info(&self, repo_id: &str) -> Result<SpaceInfo, HfError> {
        let (owner, repo) = validate_repo_id(repo_id)?;
        let url = format!("{}/api/spaces/{owner}/{repo}", self.base);
        let (_, status, body) = self.get_same_origin(&url).await?;
        if !(200..300).contains(&status) {
            return Err(self.map_http_error(status, &body));
        }
        let val: Value = serde_json::from_str(&body).map_err(|_| {
            HfError::Network(format!(
                "Unreadable Space metadata for {owner}/{repo} (HTTP {status})"
            ))
        })?;
        let private = val.get("private").and_then(Value::as_bool).ok_or_else(|| {
            HfError::Network(format!("Space metadata for {owner}/{repo} omitted visibility field"))
        })?;
        let resolved_id = val
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{owner}/{repo}"));
        let sdk = val
            .get("sdk")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        Ok(SpaceInfo { repo_id: resolved_id, private, sdk })
    }

    /// Checks whether the authenticated account can read each model repo, including gated repos.
    pub async fn check_gated_models(
        &self,
        model_ids: &[String],
    ) -> Result<Vec<GatedModelCheck>, HfError> {
        if model_ids.is_empty() {
            return Err(HfError::InvalidInput(String::from(
                "Provide at least one Hugging Face model ID",
            )));
        }
        if model_ids.len() > MAX_GATED_CHECK_MODELS {
            return Err(HfError::InvalidInput(format!(
                "Cannot check more than {MAX_GATED_CHECK_MODELS} models at once"
            )));
        }
        let mut parsed = Vec::with_capacity(model_ids.len());
        for raw in model_ids {
            parsed.push(validate_repo_id(raw)?);
        }

        let mut results = Vec::with_capacity(parsed.len());
        for (owner, repo) in parsed {
            let model_id = format!("{owner}/{repo}");
            let meta_url = format!("{}/api/models/{owner}/{repo}", self.base);
            let (final_url, status, body) = self.get_same_origin(&meta_url).await?;
            let (probe_owner, probe_repo) = final_url
                .path()
                .strip_prefix("/api/models/")
                .and_then(|rest| validate_repo_id(rest).ok())
                .unwrap_or_else(|| (owner.clone(), repo.clone()));

            match status {
                404 => {
                    results.push(GatedModelCheck {
                        model_id,
                        gated: false,
                        access_granted: false,
                        status: GatedModelStatus::NotFound,
                        accept_url: None,
                    });
                }
                401 => {
                    results.push(GatedModelCheck {
                        model_id,
                        gated: false,
                        access_granted: false,
                        status: GatedModelStatus::Unauthorized,
                        accept_url: None,
                    });
                }
                403 => {
                    results.push(GatedModelCheck {
                        accept_url: Some(format!("{HUB_BASE}/{probe_owner}/{probe_repo}")),
                        model_id,
                        gated: true,
                        access_granted: false,
                        status: GatedModelStatus::GatedApprovalRequired,
                    });
                }
                200..=299 => {
                    let val: Value = serde_json::from_str(&body).map_err(|_| {
                        HfError::Network(format!(
                            "Unreadable model metadata for {model_id} (HTTP {status})"
                        ))
                    })?;
                    if !is_repo_gated(&val) {
                        results.push(GatedModelCheck {
                            model_id,
                            gated: false,
                            access_granted: true,
                            status: GatedModelStatus::Accessible,
                            accept_url: None,
                        });
                        continue;
                    }
                    let probe_status = self.probe_gated_access(&probe_owner, &probe_repo).await?;
                    match probe_status {
                        200 | 301 | 302 | 307 | 308 => {
                            results.push(GatedModelCheck {
                                model_id,
                                gated: true,
                                access_granted: true,
                                status: GatedModelStatus::Accessible,
                                accept_url: None,
                            });
                        }
                        401 => {
                            results.push(GatedModelCheck {
                                model_id,
                                gated: true,
                                access_granted: false,
                                status: GatedModelStatus::Unauthorized,
                                accept_url: Some(format!("{HUB_BASE}/{probe_owner}/{probe_repo}")),
                            });
                        }
                        403 => {
                            results.push(GatedModelCheck {
                                model_id,
                                gated: true,
                                access_granted: false,
                                status: GatedModelStatus::GatedApprovalRequired,
                                accept_url: Some(format!("{HUB_BASE}/{probe_owner}/{probe_repo}")),
                            });
                        }
                        _ => {
                            results.push(GatedModelCheck {
                                model_id,
                                gated: true,
                                access_granted: false,
                                status: GatedModelStatus::NotFound,
                                accept_url: Some(format!("{HUB_BASE}/{probe_owner}/{probe_repo}")),
                            });
                        }
                    }
                }
                _ => return Err(self.map_http_error(status, &body)),
            }
        }
        Ok(results)
    }

    /// Creates a Hugging Face Space (`POST /api/repos/create`).
    pub async fn create_space(&self, req: &CreateSpaceRequest) -> Result<CreatedSpace, HfError> {
        let (name, org, sdk) = validate_create_space_request(req)?;
        let mut payload = json!({
            "type": "space",
            "name": name,
            "private": req.private,
            "sdk": sdk,
            "hardware": req.hardware.as_api_str(),
        });
        if let Some(ref org_name) = org
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert(String::from("organization"), Value::String(org_name.clone()));
        }
        let url = format!("{}/api/repos/create", self.base);
        let resp = self
            .http
            .post(&url)
            .header("user-agent", USER_AGENT)
            .header("content-type", "application/json")
            .bearer_auth(self.bearer)
            .body(payload.to_string())
            .send()
            .await
            .map_err(|e| HfError::Network(self.clean_text(&e.without_url().to_string())))?;
        let status = resp.status().as_u16();
        let body = read_bounded_body(resp, self.bearer).await?;

        if status == 409 && req.exist_ok {
            let owner = match org.as_deref() {
                Some(o) => o.to_owned(),
                None => self.whoami().await?.username,
            };
            let repo_id = format!("{owner}/{name}");
            let info = self.space_info(&repo_id).await?;
            if req.private && !info.private {
                return Err(HfError::AlreadyExists(format!(
                    "Existing Space {} is public, but private: true was requested",
                    info.repo_id
                )));
            }
            let space_url = format!("{HUB_BASE}/spaces/{}", info.repo_id);
            return Ok(CreatedSpace {
                repo_id: info.repo_id,
                url: space_url,
                private: info.private,
                sdk: info.sdk.unwrap_or(sdk),
                hardware: req.hardware,
                already_existed: true,
            });
        }
        if !(200..300).contains(&status) {
            return Err(self.map_http_error(status, &body));
        }

        let val: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let space_url = val
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| match org.as_deref() {
                Some(o) => format!("{HUB_BASE}/spaces/{o}/{name}"),
                None => format!("{HUB_BASE}/spaces/{name}"),
            });
        let repo_id = val
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| {
                space_url
                    .split("/spaces/")
                    .nth(1)
                    .map(|s| s.trim_end_matches('/').to_owned())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| match org.as_deref() {
                Some(o) => format!("{o}/{name}"),
                None => name.clone(),
            });

        Ok(CreatedSpace {
            repo_id,
            url: space_url,
            private: req.private,
            sdk,
            hardware: req.hardware,
            already_existed: false,
        })
    }

    /// Validates input, opens a Wax Seal [`ApprovalGate`], and calls [`Self::create_space`] only
    /// after explicit `true` confirmation.
    pub async fn create_space_with_approval<F, Fut>(
        &self,
        gate: &ApprovalGate,
        on_prompt: F,
        req: &CreateSpaceRequest,
    ) -> Result<CreatedSpace, HfError>
    where
        F: FnOnce(String) -> Fut,
        Fut: Future<Output = Result<(), String>>,
    {
        validate_create_space_request(req)?;
        let summary = approval_summary_create_space(req);
        self.wait_for_approval(
            gate,
            on_prompt,
            &summary,
            "Hugging Face Space creation was declined or cancelled",
        )
        .await?;
        self.create_space(req).await
    }

    /// Uploads files atomically via the Space NDJSON Commit API (`POST /api/spaces/{id}/commit/{rev}`).
    /// When `req.dry_run` is `true`, validates every file and returns immediately with zero HTTP calls.
    pub async fn upload_space(
        &self,
        req: &UploadSpaceRequest,
    ) -> Result<UploadedSpaceCommit, HfError> {
        let (repo_id, revision, commit_message, cleaned, total_bytes) =
            validate_upload_space_request(req, self.bearer)?;
        let file_paths: Vec<String> = cleaned.iter().map(|f| f.path.clone()).collect();
        if req.dry_run {
            return Ok(UploadedSpaceCommit {
                repo_id,
                revision,
                commit_oid: None,
                commit_url: None,
                file_count: file_paths.len(),
                file_paths,
                total_bytes,
                dry_run: true,
            });
        }

        let ndjson = build_upload_ndjson(&commit_message, &cleaned)?;
        let encoded_revision = revision.replace('/', "%2F");
        let url = format!("{}/api/spaces/{repo_id}/commit/{encoded_revision}", self.base);
        let resp = self
            .http
            .post(&url)
            .header("user-agent", USER_AGENT)
            .header("content-type", "application/x-ndjson")
            .bearer_auth(self.bearer)
            .body(ndjson)
            .send()
            .await
            .map_err(|e| HfError::Network(self.clean_text(&e.without_url().to_string())))?;
        let status = resp.status().as_u16();
        let body = read_bounded_body(resp, self.bearer).await?;
        if !(200..300).contains(&status) {
            return Err(self.map_http_error(status, &body));
        }

        let val: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let commit_oid = val
            .get("commitOid")
            .or_else(|| val.get("oid"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let commit_url = val
            .get("commitUrl")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        Ok(UploadedSpaceCommit {
            repo_id,
            revision,
            commit_oid,
            commit_url,
            file_count: file_paths.len(),
            file_paths,
            total_bytes,
            dry_run: false,
        })
    }

    /// Validates input (including blocked weight extensions and token leakage), opens a Wax Seal
    /// [`ApprovalGate`], and calls [`Self::upload_space`] only after explicit `true` confirmation.
    pub async fn upload_space_with_approval<F, Fut>(
        &self,
        gate: &ApprovalGate,
        on_prompt: F,
        req: &UploadSpaceRequest,
    ) -> Result<UploadedSpaceCommit, HfError>
    where
        F: FnOnce(String) -> Fut,
        Fut: Future<Output = Result<(), String>>,
    {
        validate_upload_space_request(req, self.bearer)?;
        let summary = approval_summary_upload_space(req);
        self.wait_for_approval(
            gate,
            on_prompt,
            &summary,
            "Hugging Face Space upload was declined or cancelled",
        )
        .await?;
        self.upload_space(req).await
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        net::Ipv4Addr,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    fn no_redirect_client() -> reqwest::Client {
        reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap()
    }

    async fn read_http_request(stream: &mut tokio::net::TcpStream) -> (String, String, String) {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let mut header_end = None;
        let mut content_len = 0usize;
        loop {
            let n = stream.read(&mut chunk).await.unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if header_end.is_none()
                && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
            {
                header_end = Some(pos + 4);
                let head_str = String::from_utf8_lossy(&buf[..pos]);
                for line in head_str.lines() {
                    let lower = line.to_ascii_lowercase();
                    if let Some(rest) = lower.strip_prefix("content-length:") {
                        content_len = rest.trim().parse().unwrap_or(0);
                    }
                }
            }
            if let Some(end) = header_end
                && buf.len() >= end + content_len
            {
                break;
            }
        }
        let end = header_end.unwrap_or(buf.len());
        let head = String::from_utf8_lossy(&buf[..end]).into_owned();
        let first_line = head.lines().next().unwrap_or("").to_owned();
        let body = String::from_utf8_lossy(&buf[end..]).into_owned();
        (first_line, head, body)
    }

    type MockResponse = (&'static str, Vec<(&'static str, String)>, String);
    type RecordedRequests = Vec<(String, String, String)>;

    async fn spawn_sequence_server_with_headers(
        responses: Vec<MockResponse>,
    ) -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<RecordedRequests>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let count = Arc::new(AtomicUsize::new(0));
        let count_bg = Arc::clone(&count);
        let handle = tokio::spawn(async move {
            let mut recorded = Vec::new();
            for (status, extra_headers, body) in responses {
                let (mut sock, _) = listener.accept().await.unwrap();
                count_bg.fetch_add(1, Ordering::SeqCst);
                let req = read_http_request(&mut sock).await;
                recorded.push(req);
                let mut hdr_block = String::new();
                for (k, v) in extra_headers {
                    hdr_block.push_str(&format!("{k}: {v}\r\n"));
                }
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{hdr_block}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
            recorded
        });
        (format!("http://127.0.0.1:{port}"), count, handle)
    }

    async fn spawn_sequence_server(
        responses: Vec<(&'static str, String)>,
    ) -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<RecordedRequests>) {
        let wrapped = responses.into_iter().map(|(s, b)| (s, Vec::new(), b)).collect();
        spawn_sequence_server_with_headers(wrapped).await
    }

    #[test]
    fn pkce_oauth_flow_reuses_oauth_rs_and_redacts_tokens() {
        run(async {
            let fake_access = "hf_pkceSecretAccessToken1234567890";
            let (token_base, _hits, server) = spawn_sequence_server(vec![(
                "200 OK",
                format!(
                    r#"{{"access_token":"{fake_access}","token_type":"bearer","expires_in":3600,"scope":"openid profile read-repos write-repos manage-repos gated-repos"}}"#
                ),
            )])
            .await;

            let mut provider = oauth_provider("hf-public-client-id");
            provider.token_url = format!("{token_base}/oauth/token");
            let flow = hf_connect_begin(provider, "Test Hero App").await.unwrap();
            let parsed = url::Url::parse(&flow.url).unwrap();
            let params: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
            let state = params.get("state").unwrap().clone();
            let redirect_uri = params.get("redirect_uri").unwrap().clone();
            let redirect_port = url::Url::parse(&redirect_uri).unwrap().port().unwrap();
            assert_eq!(params.get("code_challenge_method").map(String::as_str), Some("S256"));
            assert_eq!(
                params.get("scope").map(String::as_str),
                Some(oauth::huggingface_scopes::DEFAULT_SCOPE)
            );

            let browser = tokio::spawn(async move {
                let mut stream =
                    tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, redirect_port))
                        .await
                        .unwrap();
                let req = format!(
                    "GET /callback?code=auth-code-xyz&state={state} HTTP/1.1\r\nHost: 127.0.0.1:{redirect_port}\r\n\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut out = String::new();
                let _ = stream.read_to_string(&mut out).await;
            });

            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            let client = no_redirect_client();
            let token = flow.finish(&client, Duration::from_secs(5), cancel_rx).await.unwrap();
            browser.await.unwrap();

            assert!(!format!("{token:?}").contains(fake_access));
            assert!(token.has_scope("gated-repos"));
            assert!(token.has_scope("manage-repos"));

            let recorded = server.await.unwrap();
            assert_eq!(recorded.len(), 1);
            let form: HashMap<String, String> =
                url::form_urlencoded::parse(recorded[0].2.as_bytes()).into_owned().collect();
            assert_eq!(form.get("grant_type").map(String::as_str), Some("authorization_code"));
            assert_eq!(form.get("code").map(String::as_str), Some("auth-code-xyz"));
            assert_eq!(form.get("client_id").map(String::as_str), Some("hf-public-client-id"));
            assert!(form.get("code_verifier").is_some_and(|v| v.len() >= 43));
            assert!(!form.contains_key("client_secret"));

            let api = HfApi::new(&client, token.bearer().unwrap());
            assert!(!format!("{api:?}").contains(fake_access));
            assert!(format!("{api:?}").contains("[redacted]"));
        });
    }

    #[test]
    fn token_redaction_strips_bearer_and_echoed_hf_patterns() {
        run(async {
            let bearer = "my-custom-bearer-token-999";
            let echoed = "hf_EchoedSecretTokenAbCdEf123456";
            let (base, _hits, _server) = spawn_sequence_server(vec![
                ("403 Forbidden", format!(r#"{{"error":"denied for {bearer} and {echoed}"}}"#)),
                ("500 Internal Server Error", format!("upstream leaked {echoed} with {bearer}")),
            ])
            .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, bearer);

            let err1 = api.whoami_at(1_800_000_000).await.unwrap_err();
            let msg1 = err1.to_string();
            assert!(matches!(err1, HfError::Forbidden(_)));
            assert!(!msg1.contains(bearer));
            assert!(!msg1.contains(echoed));
            assert!(msg1.contains("hf_..."));

            let err2 = api.whoami_at(1_800_000_000).await.unwrap_err();
            let msg2 = err2.to_string();
            assert!(matches!(err2, HfError::Network(_)));
            assert!(!msg2.contains(bearer));
            assert!(!msg2.contains(echoed));
        });
    }

    #[test]
    fn whoami_30_day_age_and_pro_eligibility_checks() {
        run(async {
            // Fixed "now": 2026-12-29T00:00:00Z
            let now = parse_rfc3339_unix_secs("2026-12-29T00:00:00Z").unwrap();
            let old_oid = format!("{:08x}bc6789de012345f6", (now - 45 * SECS_PER_DAY) as u32);
            let today_rfc = "2026-12-29T00:00:00Z";

            let (base, _hits, _server) = spawn_sequence_server(vec![
                // 1) Free, verified, 31 days old (top-level createdAt) -> eligible Free
                (
                    "200 OK",
                    r#"{"id":"60a12345bc6789de012345f6","name":"alice","fullname":"Alice","emailVerified":true,"isPro":false,"createdAt":"2026-11-28T00:00:00Z","orgs":[{"name":"acme","role":"admin"}]}"#.to_owned(),
                ),
                // 2) Free, verified, 29 days old -> ineligible AccountTooNew
                (
                    "200 OK",
                    r#"{"id":"60a12345bc6789de012345f6","name":"bob","emailVerified":true,"isPro":false,"createdAt":"2026-11-30T00:00:00Z"}"#.to_owned(),
                ),
                // 3) Free, verified, no top-level createdAt; ObjectId is 45 days old while token createdAt is today!
                (
                    "200 OK",
                    format!(
                        r#"{{"id":"{old_oid}","name":"carol","emailVerified":true,"isPro":false,"auth":{{"accessToken":{{"createdAt":"{today_rfc}"}}}}}}"#
                    ),
                ),
                // 4) Free, unverified email, old account -> ineligible EmailUnverified
                (
                    "200 OK",
                    r#"{"id":"60a12345bc6789de012345f6","name":"dave","emailVerified":false,"isPro":false,"createdAt":"2026-01-01T00:00:00Z"}"#.to_owned(),
                ),
                // 5) PRO, even created today and email unverified -> eligible Pro
                (
                    "200 OK",
                    r#"{"id":"60a12345bc6789de012345f6","name":"eve","emailVerified":false,"isPro":true,"createdAt":"2026-12-29T00:00:00Z"}"#.to_owned(),
                ),
            ])
            .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, "hf_testTokenForWhoami123456");

            let w1 = api.whoami_at(now).await.unwrap();
            assert_eq!(w1.username, "alice");
            assert_eq!(w1.eligibility.tier, ZeroGpuTier::Free);
            assert!(w1.eligibility.eligible);
            assert_eq!(w1.eligibility.max_zerogpu_spaces, 2);
            assert_eq!(w1.eligibility.quota_multiplier, 1);
            assert_eq!(w1.eligibility.account_age_days, Some(31));
            assert_eq!(w1.orgs.len(), 1);

            let w2 = api.whoami_at(now).await.unwrap();
            assert_eq!(w2.eligibility.tier, ZeroGpuTier::Ineligible);
            assert!(!w2.eligibility.eligible);
            assert_eq!(
                w2.eligibility.reasons,
                vec![ZeroGpuIneligibilityReason::AccountTooNew {
                    account_age_days: 29,
                    required_days: 30,
                }]
            );

            let w3 = api.whoami_at(now).await.unwrap();
            assert_eq!(w3.eligibility.tier, ZeroGpuTier::Free);
            assert!(w3.eligibility.eligible);
            assert_eq!(w3.eligibility.account_age_days, Some(45));

            let w4 = api.whoami_at(now).await.unwrap();
            assert_eq!(w4.eligibility.tier, ZeroGpuTier::Ineligible);
            assert!(!w4.eligibility.eligible);
            assert_eq!(w4.eligibility.reasons, vec![ZeroGpuIneligibilityReason::EmailUnverified]);

            let w5 = api.whoami_at(now).await.unwrap();
            assert_eq!(w5.eligibility.tier, ZeroGpuTier::Pro);
            assert!(w5.eligibility.eligible);
            assert_eq!(w5.eligibility.max_zerogpu_spaces, 10);
            assert_eq!(w5.eligibility.quota_multiplier, 8);
            assert!(w5.eligibility.reasons.is_empty());
        });
    }

    #[test]
    fn check_gated_models_distinguishes_accessible_gated_missing_and_unauthorized() {
        run(async {
            let (base, hits, _server) = spawn_sequence_server(vec![
                ("200 OK", r#"{"id":"org/open-model","gated":false}"#.to_owned()),
                ("200 OK", r#"{"id":"org/gated-ok","gated":"auto"}"#.to_owned()),
                ("302 Found", String::new()),
                ("200 OK", r#"{"id":"org/gated-no","gated":"manual"}"#.to_owned()),
                ("403 Forbidden", String::new()),
                ("404 Not Found", r#"{"error":"Repository not found"}"#.to_owned()),
                ("401 Unauthorized", r#"{"error":"Invalid token"}"#.to_owned()),
            ])
            .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, "hf_testTokenGated12345678");

            // Invalid model ID fails before any HTTP request.
            assert!(matches!(
                api.check_gated_models(&[String::from("bad-no-slash")]).await,
                Err(HfError::InvalidInput(_))
            ));
            assert_eq!(hits.load(Ordering::SeqCst), 0);

            let checks = api
                .check_gated_models(&[
                    String::from("org/open-model"),
                    String::from("org/gated-ok"),
                    String::from("org/gated-no"),
                    String::from("org/missing"),
                    String::from("org/unauth"),
                ])
                .await
                .unwrap();
            assert_eq!(checks.len(), 5);
            assert_eq!(checks[0].status, GatedModelStatus::Accessible);
            assert!(!checks[0].gated);
            assert_eq!(checks[1].status, GatedModelStatus::Accessible);
            assert!(checks[1].gated);
            assert!(checks[1].access_granted);
            assert_eq!(checks[2].status, GatedModelStatus::GatedApprovalRequired);
            assert!(!checks[2].access_granted);
            assert_eq!(
                checks[2].accept_url.as_deref(),
                Some("https://huggingface.co/org/gated-no")
            );
            assert_eq!(checks[3].status, GatedModelStatus::NotFound);
            assert_eq!(checks[4].status, GatedModelStatus::Unauthorized);
        });
    }

    #[test]
    fn create_space_with_approval_enforces_wax_seal_and_gradio_zerogpu() {
        run(async {
            let (base, hits, server) = spawn_sequence_server(vec![
                (
                    "200 OK",
                    r#"{"url":"https://huggingface.co/spaces/alice/my-space","name":"alice/my-space"}"#.to_owned(),
                ),
                ("409 Conflict", r#"{"error":"You already created this space"}"#.to_owned()),
                (
                    "200 OK",
                    r#"{"id":"60a12345bc6789de012345f6","name":"alice","emailVerified":true,"isPro":true}"#.to_owned(),
                ),
                (
                    "200 OK",
                    r#"{"id":"alice/my-space","private":true,"sdk":"gradio"}"#.to_owned(),
                ),
                ("409 Conflict", r#"{"error":"You already created this space"}"#.to_owned()),
                (
                    "200 OK",
                    r#"{"id":"60a12345bc6789de012345f6","name":"alice","emailVerified":true,"isPro":true}"#.to_owned(),
                ),
                (
                    "200 OK",
                    r#"{"id":"alice/my-space","private":false,"sdk":"gradio"}"#.to_owned(),
                ),
            ])
            .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, "hf_testTokenCreate12345678");
            let gate = ApprovalGate::new();

            // Non-Gradio SDK with ZeroGPU fails before approval or HTTP.
            let bad_req = CreateSpaceRequest {
                name: String::from("bad-space"),
                organization: None,
                private: true,
                hardware: SpaceHardware::ZeroGpu,
                sdk: String::from("docker"),
                exist_ok: false,
            };
            assert!(matches!(
                api.create_space_with_approval(&gate, |_| async { Ok(()) }, &bad_req).await,
                Err(HfError::InvalidInput(_))
            ));
            assert_eq!(hits.load(Ordering::SeqCst), 0);

            // Declined approval makes zero HTTP requests.
            let req = CreateSpaceRequest {
                name: String::from("my-space"),
                organization: None,
                private: true,
                hardware: SpaceHardware::ZeroGpu,
                sdk: String::from("gradio"),
                exist_ok: false,
            };
            let declined = api
                .create_space_with_approval(
                    &gate,
                    |label| {
                        gate.answer(&label, false);
                        async { Ok(()) }
                    },
                    &req,
                )
                .await;
            assert!(matches!(declined, Err(HfError::ApprovalDenied(_))));
            assert_eq!(hits.load(Ordering::SeqCst), 0);

            // Approved with verified Wax Seal digest succeeds.
            let summary = approval_summary_create_space(&req);
            let (_, expected_digest) = approval_payload_digest(&summary).unwrap();
            let created = api
                .create_space_with_approval(
                    &gate,
                    |label| {
                        let view = gate.view(&label).unwrap();
                        assert_eq!(view.digest, expected_digest);
                        assert!(!gate.answer_with_digest(&label, true, "deadbeef"));
                        assert!(gate.answer_with_digest(&label, true, &view.digest));
                        async { Ok(()) }
                    },
                    &req,
                )
                .await
                .unwrap();
            assert_eq!(created.repo_id, "alice/my-space");
            assert!(created.private);
            assert_eq!(created.hardware, SpaceHardware::ZeroGpu);
            assert!(!created.already_existed);

            // 409 with exist_ok: true resolves owner and verifies actual private visibility.
            let existing_req = CreateSpaceRequest { exist_ok: true, ..req };
            let existing = api.create_space(&existing_req).await.unwrap();
            assert!(existing.already_existed);
            assert!(existing.private);
            assert_eq!(existing.repo_id, "alice/my-space");
            assert_eq!(existing.url, "https://huggingface.co/spaces/alice/my-space");

            // 409 with exist_ok: true fails closed when existing Space is public and private: true was requested.
            let public_conflict = api.create_space(&existing_req).await.unwrap_err();
            assert!(matches!(public_conflict, HfError::AlreadyExists(_)));
            assert!(public_conflict.to_string().contains("public"));

            // Multibyte UTF-8 timestamps must return None instead of panicking.
            assert_eq!(parse_rfc3339_unix_secs("éééé-01-01T00:00:00Z"), None);

            let recorded = server.await.unwrap();
            assert_eq!(recorded.len(), 7);
            assert!(recorded[2].0.starts_with("GET /api/whoami-v2 "));
            assert!(recorded[3].0.starts_with("GET /api/spaces/alice/my-space "));
            let body: Value = serde_json::from_str(&recorded[0].2).unwrap();
            assert_eq!(body["type"], "space");
            assert_eq!(body["private"], true);
            assert_eq!(body["sdk"], "gradio");
            assert_eq!(body["hardware"], "zero-a10g");
        });
    }

    #[test]
    fn upload_space_enforces_wax_seal_dry_run_weight_block_and_token_block() {
        run(async {
            let (base, hits, server) = spawn_sequence_server(vec![(
                "200 OK",
                r#"{"commitOid":"abc123def456","commitUrl":"https://huggingface.co/spaces/alice/my-space/commit/abc123def456"}"#.to_owned(),
            )])
            .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, "hf_testTokenUpload12345678");
            let gate = ApprovalGate::new();

            // Blocked model-weight extension fails before approval or HTTP.
            let weight_req = UploadSpaceRequest {
                repo_id: String::from("alice/my-space"),
                revision: String::from("main"),
                commit_message: String::from("Add model"),
                files: vec![SpaceFile {
                    path: String::from("weights/model.SAFETENSORS"),
                    content: String::from("not real"),
                }],
                dry_run: false,
            };
            assert!(matches!(
                api.upload_space_with_approval(&gate, |_| async { Ok(()) }, &weight_req).await,
                Err(HfError::InvalidInput(_))
            ));
            assert_eq!(hits.load(Ordering::SeqCst), 0);

            // Embedded HF token fails before approval or HTTP.
            let leak_req = UploadSpaceRequest {
                repo_id: String::from("alice/my-space"),
                revision: String::from("main"),
                commit_message: String::from("Add config"),
                files: vec![SpaceFile {
                    path: String::from("app.py"),
                    content: String::from("TOKEN = 'hf_EmbeddedLeakValue1234567890'"),
                }],
                dry_run: false,
            };
            assert!(matches!(
                api.upload_space_with_approval(&gate, |_| async { Ok(()) }, &leak_req).await,
                Err(HfError::InvalidInput(_))
            ));
            assert_eq!(hits.load(Ordering::SeqCst), 0);

            // dry_run succeeds with zero HTTP calls.
            let dry_req = UploadSpaceRequest {
                repo_id: String::from("alice/my-space"),
                revision: String::from("main"),
                commit_message: String::from("Initial Gradio 5 app"),
                files: vec![
                    SpaceFile {
                        path: String::from("app.py"),
                        content: String::from("print('hi')\n"),
                    },
                    SpaceFile {
                        path: String::from("requirements.txt"),
                        content: String::from("gradio>=5.0.0,<6.0.0\n"),
                    },
                ],
                dry_run: true,
            };
            let dry = api.upload_space(&dry_req).await.unwrap();
            assert!(dry.dry_run);
            assert_eq!(dry.file_count, 2);
            assert_eq!(hits.load(Ordering::SeqCst), 0);

            // Approved live upload verifies Wax Seal digest and sends valid NDJSON.
            let live_req = UploadSpaceRequest { dry_run: false, ..dry_req };
            let summary = approval_summary_upload_space(&live_req);
            let (_, expected_digest) = approval_payload_digest(&summary).unwrap();
            let uploaded = api
                .upload_space_with_approval(
                    &gate,
                    |label| {
                        let view = gate.view(&label).unwrap();
                        assert_eq!(view.digest, expected_digest);
                        assert!(gate.answer_with_digest(&label, true, &view.digest));
                        async { Ok(()) }
                    },
                    &live_req,
                )
                .await
                .unwrap();
            assert!(!uploaded.dry_run);
            assert_eq!(uploaded.commit_oid.as_deref(), Some("abc123def456"));

            let recorded = server.await.unwrap();
            assert_eq!(recorded.len(), 1);
            assert!(recorded[0].0.starts_with("POST /api/spaces/alice/my-space/commit/main "));
            assert!(
                recorded[0].1.to_ascii_lowercase().contains("content-type: application/x-ndjson")
            );
            let lines: Vec<Value> =
                recorded[0].2.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).collect();
            assert_eq!(lines.len(), 3);
            assert_eq!(lines[0]["key"], "header");
            assert_eq!(lines[0]["value"]["summary"], "Initial Gradio 5 app");
            assert_eq!(lines[1]["key"], "file");
            assert_eq!(lines[1]["value"]["path"], "app.py");
            assert_eq!(lines[1]["value"]["encoding"], "base64");
            let decoded = STANDARD.decode(lines[1]["value"]["content"].as_str().unwrap()).unwrap();
            assert_eq!(String::from_utf8(decoded).unwrap(), "print('hi')\n");

            // Public visibility warning surfaces in Wax Seal upload approval summary.
            let pub_summary = approval_summary_upload_space_with_visibility(&live_req, Some(false));
            assert_eq!(pub_summary["private"], false);
            assert!(pub_summary["warnings"].as_array().is_some_and(|w| !w.is_empty()));
        });
    }

    #[test]
    fn check_gated_models_follows_same_origin_redirects_and_blocks_cross_origin() {
        run(async {
            let (base, _hits, server) = spawn_sequence_server_with_headers(vec![
                (
                    "307 Temporary Redirect",
                    vec![("Location", String::from("/api/models/ACE-Music/Ace-Step1.5"))],
                    String::new(),
                ),
                ("200 OK", vec![], r#"{"id":"ACE-Music/Ace-Step1.5","gated":false}"#.to_owned()),
                ("200 OK", vec![], r#"{"id":"org/other","gated":false}"#.to_owned()),
                (
                    "307 Temporary Redirect",
                    vec![("Location", String::from("https://evil.example/api/models/a/b"))],
                    String::new(),
                ),
            ])
            .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, "hf_testRedirectToken123456");

            let batch = api
                .check_gated_models(&[
                    String::from("ACE-Step/Ace-Step1.5"),
                    String::from("org/other"),
                ])
                .await
                .unwrap();
            assert_eq!(batch.len(), 2);
            assert_eq!(batch[0].status, GatedModelStatus::Accessible);
            assert_eq!(batch[1].status, GatedModelStatus::Accessible);

            let err = api.check_gated_models(&[String::from("org/evil-redir")]).await.unwrap_err();
            assert!(matches!(err, HfError::Refused(_)));

            let recorded = server.await.unwrap();
            assert_eq!(recorded.len(), 4);
            assert!(recorded[1].0.starts_with("GET /api/models/ACE-Music/Ace-Step1.5 "));
        });
    }

    #[test]
    fn upload_space_encodes_slash_revision_in_commit_url() {
        run(async {
            let (base, _hits, server) =
                spawn_sequence_server(vec![("200 OK", r#"{"commitOid":"def456"}"#.to_owned())])
                    .await;

            let client = no_redirect_client();
            let api = HfApi::with_base(&client, &base, "hf_testSlashBranch123456");
            let req = UploadSpaceRequest {
                repo_id: String::from("alice/my-space"),
                revision: String::from("feature/setup"),
                commit_message: String::from("Branch upload"),
                files: vec![SpaceFile {
                    path: String::from("app.py"),
                    content: String::from("print(1)\n"),
                }],
                dry_run: false,
            };
            let res = api.upload_space(&req).await.unwrap();
            assert_eq!(res.commit_oid.as_deref(), Some("def456"));
            let recorded = server.await.unwrap();
            assert!(
                recorded[0]
                    .0
                    .starts_with("POST /api/spaces/alice/my-space/commit/feature%2Fsetup ")
            );
        });
    }
}
