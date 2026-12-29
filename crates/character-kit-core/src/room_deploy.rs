//! Multi-worker Cloudflare Data Room deployment primitives and post-quantum secret minting.
//!
//! Mints FIPS 204 `ML-DSA-65` signing seeds (`PQ_SIGNING_SEED_V2`), FIPS 203 `ML-KEM-768` private
//! seeds (`PQ_KEM_PRIVATE_SEED_V1`), HMAC password peppers (`PASSWORD_PEPPER`), and public-only
//! verification JWKS (`PQ_VERIFY_KEYS_V2`). Secret material stays wrapped in [`Zeroizing`], never
//! implements `Serialize`, and is redacted from all `Debug` output and approval summaries.

use std::{collections::HashSet, fmt, future::Future, time::Duration};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ml_dsa::{Keypair, MlDsa65, Seed, SigningKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::{
    approval::ApprovalGate,
    bundle::{
        ArtifactsBinding, Bundle, KvBinding, UploadBindings, sha256_hex,
        validate_artifacts_binding, validate_worker_binding_name,
    },
    cloudflare::{
        Api, CustomDomain, DeployError, WorkerAttachment, WorkerRoute, extract_route_hostname,
        half_done, validate_account_id, validate_d1_name, validate_health_path, validate_hostname,
        validate_kv_namespace_title, validate_r2_bucket_name, validate_route_pattern,
        validate_script_name, validate_secret_name, validate_worker_environment, validate_zone_id,
        wait_for_health,
    },
    pq_auth::{MlDsa65Keyring, MobileAuthCallback, PqAuthConfig, SessionConfig},
};

/// Environment binding name for the 32-byte `ML-DSA-65` raw signing seed.
pub const SECRET_PQ_SIGNING_SEED_V2: &str = "PQ_SIGNING_SEED_V2";
/// Environment binding name for the 64-byte `ML-KEM-768` raw private seed.
pub const SECRET_PQ_KEM_PRIVATE_SEED_V1: &str = "PQ_KEM_PRIVATE_SEED_V1";
/// Environment binding name for the 32-byte HMAC-SHA256 password pepper.
pub const SECRET_PASSWORD_PEPPER: &str = "PASSWORD_PEPPER";
/// Environment binding name for the public-only `ML-DSA-65` JWKS verification document.
pub const SECRET_PQ_VERIFY_KEYS_V2: &str = "PQ_VERIFY_KEYS_V2";

const DEFAULT_SIGNING_KID: &str = "dsa-v2-primary";
const DEFAULT_KEM_KID: &str = "kem-v1-primary";
const PLACEHOLDER_D1_UUID: &str = "00000000-0000-4000-8000-000000000000";
const PLACEHOLDER_KV_ID: &str = "00000000000000000000000000000000";
const WORKERS_AI_BILLING_NOTE: &str = "Workers AI binding attached: 10,000 Neurons/day free; Paid Cloudflare accounts bill $0.011/1,000 Neurons past free allocation";

/// Secret binding minted natively for a multi-worker room deployment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RoomSecretKind {
    PqSigningSeedV2,
    PqKemPrivateSeedV1,
    PasswordPepper,
    PqVerifyKeysV2,
}

impl RoomSecretKind {
    pub const ALL: [Self; 4] = [
        Self::PqSigningSeedV2,
        Self::PqKemPrivateSeedV1,
        Self::PasswordPepper,
        Self::PqVerifyKeysV2,
    ];

    pub fn is_known_name(name: &str) -> bool {
        Self::ALL.iter().any(|k| k.as_str() == name)
    }

    /// Returns the exact Cloudflare Worker secret binding name.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PqSigningSeedV2 => SECRET_PQ_SIGNING_SEED_V2,
            Self::PqKemPrivateSeedV1 => SECRET_PQ_KEM_PRIVATE_SEED_V1,
            Self::PasswordPepper => SECRET_PASSWORD_PEPPER,
            Self::PqVerifyKeysV2 => SECRET_PQ_VERIFY_KEYS_V2,
        }
    }
}

/// Role of a Worker within a multi-worker room deployment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoomWorkerRole {
    Web,
    Mcp,
    Backup,
}

impl RoomWorkerRole {
    /// Returns the lowercase role identifier.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::Mcp => "mcp",
            Self::Backup => "backup",
        }
    }

    /// Least-privilege default set of generated PQ secrets pushed to each role.
    pub fn default_generated_secrets(self) -> Vec<RoomSecretKind> {
        match self {
            Self::Web => vec![
                RoomSecretKind::PqSigningSeedV2,
                RoomSecretKind::PqKemPrivateSeedV1,
                RoomSecretKind::PasswordPepper,
                RoomSecretKind::PqVerifyKeysV2,
            ],
            Self::Mcp => vec![RoomSecretKind::PqVerifyKeysV2],
            Self::Backup => Vec::new(),
        }
    }
}

/// Validates a post-quantum key identifier (`^[A-Za-z0-9_-]{1,64}$`).
pub fn validate_pq_kid(kid: &str) -> Result<String, DeployError> {
    let clean = kid.trim();
    if clean.is_empty()
        || clean.len() > 64
        || !clean.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(DeployError::Local(String::from(
            "PQ key ID must be 1 to 64 ASCII letters, digits, hyphens, or underscores",
        )));
    }
    Ok(clean.to_owned())
}

/// Web-safe metadata describing minted post-quantum secrets (zero secret material).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSecretMetadata {
    pub signing_kid: String,
    pub kem_kid: String,
    pub verify_key_sha256: String,
    pub generated_secret_names: Vec<String>,
}

/// Minted post-quantum secret material held strictly in native Rust memory.
///
/// Intentionally does NOT implement `Serialize` and redacts every field in `Debug`.
pub struct RoomSecretBundle {
    signing_kid: String,
    kem_kid: String,
    verify_key_sha256: String,
    signing_seed_v2: Zeroizing<String>,
    kem_private_seed_v1: Zeroizing<String>,
    password_pepper: Zeroizing<String>,
    verify_keys_v2: Zeroizing<String>,
}

impl fmt::Debug for RoomSecretBundle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RoomSecretBundle")
            .field("signing_kid", &self.signing_kid)
            .field("kem_kid", &self.kem_kid)
            .field("verify_key_sha256", &self.verify_key_sha256)
            .field("signing_seed_v2", &"[redacted]")
            .field("kem_private_seed_v1", &"[redacted]")
            .field("password_pepper", &"[redacted]")
            .field("verify_keys_v2", &"[redacted]")
            .finish()
    }
}

impl RoomSecretBundle {
    /// Generates fresh CSPRNG `ML-DSA-65` seed, `ML-KEM-768` seed, pepper, and derived JWKS.
    pub fn generate(signing_kid: Option<&str>, kem_kid: Option<&str>) -> Result<Self, DeployError> {
        let mut signing_seed = Zeroizing::new([0u8; 32]);
        let mut kem_seed = Zeroizing::new([0u8; 64]);
        let mut pepper = Zeroizing::new([0u8; 32]);
        getrandom::fill(signing_seed.as_mut()).map_err(|e| DeployError::Local(e.to_string()))?;
        getrandom::fill(kem_seed.as_mut()).map_err(|e| DeployError::Local(e.to_string()))?;
        getrandom::fill(pepper.as_mut()).map_err(|e| DeployError::Local(e.to_string()))?;
        let s_kid = signing_kid.unwrap_or(DEFAULT_SIGNING_KID);
        let k_kid = kem_kid.unwrap_or(DEFAULT_KEM_KID);
        Self::from_zeroizing_seeds(&signing_seed, &kem_seed, &pepper, s_kid, k_kid)
    }

    /// Constructs a [`RoomSecretBundle`] deterministically from raw seed bytes (zeroized on drop).
    pub fn from_raw_seeds(
        signing_seed: [u8; 32],
        kem_seed: [u8; 64],
        pepper: [u8; 32],
        signing_kid: &str,
        kem_kid: &str,
    ) -> Result<Self, DeployError> {
        let signing_seed = Zeroizing::new(signing_seed);
        let kem_seed = Zeroizing::new(kem_seed);
        let pepper = Zeroizing::new(pepper);
        Self::from_zeroizing_seeds(&signing_seed, &kem_seed, &pepper, signing_kid, kem_kid)
    }

    fn from_zeroizing_seeds(
        signing_seed: &Zeroizing<[u8; 32]>,
        kem_seed: &Zeroizing<[u8; 64]>,
        pepper: &Zeroizing<[u8; 32]>,
        signing_kid: &str,
        kem_kid: &str,
    ) -> Result<Self, DeployError> {
        let clean_signing_kid = validate_pq_kid(signing_kid)?;
        let clean_kem_kid = validate_pq_kid(kem_kid)?;

        let signing_seed_v2 = Zeroizing::new(URL_SAFE_NO_PAD.encode(signing_seed.as_slice()));
        let kem_private_seed_v1 = Zeroizing::new(URL_SAFE_NO_PAD.encode(kem_seed.as_slice()));
        let password_pepper = Zeroizing::new(URL_SAFE_NO_PAD.encode(pepper.as_slice()));

        let seed: &Seed = (&**signing_seed).into();
        let signing_key = SigningKey::<MlDsa65>::from_seed(seed);
        let encoded_pub = signing_key.verifying_key().encode();
        let pub_bytes = encoded_pub.as_slice();
        let verify_key_sha256 = sha256_hex(pub_bytes);
        let pub_b64 = URL_SAFE_NO_PAD.encode(pub_bytes);

        let jwks = json!({
            "keys": [{
                "alg": "ML-DSA-65",
                "kid": clean_signing_kid,
                "kty": "AKP",
                "pub": pub_b64,
                "use": "sig",
            }]
        });
        let jwks_str =
            serde_json::to_string(&jwks).map_err(|e| DeployError::Local(e.to_string()))?;

        Ok(Self {
            signing_kid: clean_signing_kid,
            kem_kid: clean_kem_kid,
            verify_key_sha256,
            signing_seed_v2,
            kem_private_seed_v1,
            password_pepper,
            verify_keys_v2: Zeroizing::new(jwks_str),
        })
    }

    /// Returns web-safe metadata with zero secret values.
    pub fn metadata(&self) -> RoomSecretMetadata {
        RoomSecretMetadata {
            signing_kid: self.signing_kid.clone(),
            kem_kid: self.kem_kid.clone(),
            verify_key_sha256: self.verify_key_sha256.clone(),
            generated_secret_names: vec![
                String::from(SECRET_PQ_SIGNING_SEED_V2),
                String::from(SECRET_PQ_KEM_PRIVATE_SEED_V1),
                String::from(SECRET_PASSWORD_PEPPER),
                String::from(SECRET_PQ_VERIFY_KEYS_V2),
            ],
        }
    }

    /// Returns deduplicated `(binding_name, secret_value)` pairs for `kinds`.
    pub fn secrets_for_kinds(&self, kinds: &[RoomSecretKind]) -> Vec<(&'static str, &str)> {
        let mut seen = HashSet::new();
        let mut out = Vec::with_capacity(kinds.len());
        for kind in kinds {
            if !seen.insert(*kind) {
                continue;
            }
            let val = match kind {
                RoomSecretKind::PqSigningSeedV2 => self.signing_seed_v2.as_str(),
                RoomSecretKind::PqKemPrivateSeedV1 => self.kem_private_seed_v1.as_str(),
                RoomSecretKind::PasswordPepper => self.password_pepper.as_str(),
                RoomSecretKind::PqVerifyKeysV2 => self.verify_keys_v2.as_str(),
            };
            out.push((kind.as_str(), val));
        }
        out
    }

    /// Builds an `ML-DSA-65` public verifier keyring directly from the minted JWKS in memory.
    pub fn build_ml_dsa65_keyring(&self) -> Result<MlDsa65Keyring, DeployError> {
        MlDsa65Keyring::from_jwks_json(self.verify_keys_v2.as_str())
            .map_err(|e| DeployError::Local(format!("Invalid minted ML-DSA-65 JWKS: {e}")))
    }

    /// Constructs and validates a [`PqAuthConfig`] wired with the minted public JWKS in memory.
    pub fn build_pq_auth_config(
        &self,
        session: SessionConfig,
        allowed_origins: Vec<String>,
        mobile_callback: Option<MobileAuthCallback>,
        prefers_ephemeral_session: bool,
        passkey_rp_id: Option<String>,
    ) -> Result<PqAuthConfig, DeployError> {
        let cfg = PqAuthConfig {
            session,
            jwks_json: Some(self.verify_keys_v2.as_str().to_owned()),
            jwks_uri: None,
            allowed_origins,
            mobile_callback,
            prefers_ephemeral_session,
            passkey_rp_id,
        };
        cfg.validate().map_err(DeployError::Local)?;
        Ok(cfg)
    }
}

/// One Workers KV namespace provisioned for a multi-worker room deployment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomKvSpec {
    pub binding: String,
    pub title: String,
}

/// Deployment specification for one Worker (`web`, `mcp`, or optional `backup`) in a room.
pub struct RoomWorkerPlan<'a> {
    pub role: RoomWorkerRole,
    pub script_name: String,
    pub bundle: &'a Bundle,
    pub bind_d1: bool,
    pub kv_binding_names: Vec<String>,
    pub workers_ai_binding: Option<String>,
    pub artifacts_bindings: Vec<ArtifactsBinding>,
    pub attachment: Option<WorkerAttachment>,
    pub enable_workers_dev: bool,
    pub health_path: Option<String>,
    pub skip_health_check: bool,
    pub extra_secrets: Vec<(String, Zeroizing<String>)>,
    pub generated_secrets: Option<Vec<RoomSecretKind>>,
    pub adding_crons: usize,
}

impl fmt::Debug for RoomWorkerPlan<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let extra_names: Vec<&str> = self.extra_secrets.iter().map(|(k, _)| k.as_str()).collect();
        f.debug_struct("RoomWorkerPlan")
            .field("role", &self.role)
            .field("script_name", &self.script_name)
            .field("bind_d1", &self.bind_d1)
            .field("kv_binding_names", &self.kv_binding_names)
            .field("workers_ai_binding", &self.workers_ai_binding)
            .field("artifacts_bindings", &self.artifacts_bindings)
            .field("attachment", &self.attachment)
            .field("enable_workers_dev", &self.enable_workers_dev)
            .field("health_path", &self.health_path)
            .field("skip_health_check", &self.skip_health_check)
            .field("extra_secret_names", &extra_names)
            .field("generated_secrets", &self.generated_secrets)
            .field("adding_crons", &self.adding_crons)
            .finish()
    }
}

/// Full specification for deploying a multi-worker room (`web` + `mcp` + optional `backup`).
pub struct RoomDeployPlan<'a> {
    pub account_id: String,
    pub d1_name: Option<String>,
    pub kv_namespaces: Vec<RoomKvSpec>,
    pub r2_buckets: Vec<String>,
    pub web: RoomWorkerPlan<'a>,
    pub mcp: RoomWorkerPlan<'a>,
    pub backup: Option<RoomWorkerPlan<'a>>,
    pub mint_pq_secrets: bool,
    pub rotate_pq_secrets: bool,
    pub signing_kid: Option<String>,
    pub kem_kid: Option<String>,
    pub health_tries: u32,
    pub health_gap: Duration,
}

/// Provisioned Workers KV namespace summary returned in [`RoomDeployOutcome`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvisionedKv {
    pub binding: String,
    pub title: String,
    pub id: String,
}

/// Attached custom domain or Worker route returned in [`RoomWorkerOutcome`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AttachedTarget {
    CustomDomain(CustomDomain),
    Route(WorkerRoute),
}

/// Deployment result for a single Worker in a room (contains secret names only, never values).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomWorkerOutcome {
    pub role: RoomWorkerRole,
    pub script_name: String,
    pub worker_url: Option<String>,
    pub workers_dev_url: Option<String>,
    pub attachment: Option<AttachedTarget>,
    pub workers_ai_binding: Option<String>,
    pub artifacts_bindings: Vec<ArtifactsBinding>,
    pub kv_bindings: Vec<KvBinding>,
    pub applied_secrets: Vec<String>,
}

/// Web-safe outcome of a multi-worker room deploy (zero secret values).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomDeployOutcome {
    pub account_id: String,
    pub d1_id: Option<String>,
    pub kv_namespaces: Vec<ProvisionedKv>,
    pub r2_buckets: Vec<String>,
    pub web: RoomWorkerOutcome,
    pub mcp: RoomWorkerOutcome,
    pub backup: Option<RoomWorkerOutcome>,
    pub pq_secrets: Option<RoomSecretMetadata>,
}

/// Result of executing a multi-worker room deploy, keeping minted secrets native-only.
///
/// Intentionally does NOT implement `Serialize` and redacts `minted_secrets` in `Debug`.
pub struct RoomDeployExecution {
    pub outcome: RoomDeployOutcome,
    minted_secrets: Option<RoomSecretBundle>,
}

impl fmt::Debug for RoomDeployExecution {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RoomDeployExecution")
            .field("outcome", &self.outcome)
            .field("minted_secrets", &self.minted_secrets)
            .finish()
    }
}

impl RoomDeployExecution {
    /// Returns the minted post-quantum secret bundle for native-only integrations.
    pub fn minted_secrets(&self) -> Option<&RoomSecretBundle> {
        self.minted_secrets.as_ref()
    }
}

struct PreparedWorker<'a> {
    plan: &'a RoomWorkerPlan<'a>,
    script_name: String,
    workers_ai_binding: Option<String>,
    artifacts_bindings: Vec<ArtifactsBinding>,
    kv_binding_names: Vec<String>,
    attachment: Option<WorkerAttachment>,
    resolved_zone_id: Option<String>,
    health_path: String,
    replaces_existing: bool,
    existing_secret_names: Vec<String>,
    generated_kinds: Vec<RoomSecretKind>,
}

/// Validated, preflighted room deploy plan ready for SHA-256 [`ApprovalGate`] confirmation.
pub struct PreparedRoomDeploy<'a> {
    account_id: String,
    d1_name: Option<String>,
    kv_namespaces: Vec<RoomKvSpec>,
    r2_buckets: Vec<String>,
    combined_migrations: Vec<crate::cloudflare::D1Migration>,
    workers: Vec<PreparedWorker<'a>>,
    mint_pq_secrets: bool,
    rotate_pq_secrets: bool,
    signing_kid: String,
    kem_kid: String,
    health_tries: u32,
    health_gap: Duration,
    /// Web-safe JSON approval summary covered by the SHA-256 [`ApprovalGate`] digest.
    pub summary: Value,
}

impl PreparedRoomDeploy<'_> {
    /// Returns whether execution will mint fresh post-quantum secrets (vs preserving existing).
    pub fn will_mint_pq_secrets(&self) -> bool {
        self.mint_pq_secrets
    }

    /// Returns whether execution will mint and push `PQ_SIGNING_SEED_V2` to the `web` Worker.
    pub fn web_generates_signing_seed(&self) -> bool {
        self.mint_pq_secrets
            && self.workers.iter().any(|w| {
                w.plan.role == RoomWorkerRole::Web
                    && w.generated_kinds.contains(&RoomSecretKind::PqSigningSeedV2)
            })
    }
}

fn resolve_worker_ai(
    bundle: &Bundle,
    requested: Option<&str>,
) -> Result<Option<String>, DeployError> {
    let explicit = requested
        .map(validate_worker_binding_name)
        .transpose()
        .map_err(|e| DeployError::Local(e.to_string()))?
        .map(str::to_owned);
    Ok(explicit.or_else(|| bundle.ai_binding_name()))
}

fn resolve_worker_artifacts(
    bundle: &Bundle,
    requested: &[ArtifactsBinding],
) -> Result<Vec<ArtifactsBinding>, DeployError> {
    let mut resolved =
        bundle.artifacts_bindings().map_err(|e| DeployError::Local(e.to_string()))?;
    for extra in requested {
        let valid = validate_artifacts_binding(&extra.name, &extra.namespace)
            .map_err(|e| DeployError::Local(e.to_string()))?;
        if let Some(existing) = resolved.iter().find(|b| b.name == valid.name) {
            if existing.namespace != valid.namespace {
                return Err(DeployError::Local(format!(
                    "Conflicting Artifacts binding namespaces for {}: {} and {}",
                    valid.name, existing.namespace, valid.namespace
                )));
            }
            continue;
        }
        resolved.push(valid);
    }
    Ok(resolved)
}

/// Derives a reachable HTTPS public URL from a route pattern when the host has no wildcard.
/// Preserves non-wildcard path prefixes (`mcp.example.org/*` -> `https://mcp.example.org`,
/// `api.example.org/mcp/*` -> `https://api.example.org/mcp`, `api.example.org/v1` ->
/// `https://api.example.org/v1`).
pub fn route_url_if_non_wildcard(pattern: &str) -> Option<String> {
    let trimmed = pattern.trim();
    let (host_part, path_part) = match trimmed.split_once('/') {
        Some((h, p)) => (h, Some(p)),
        None => (trimmed, None),
    };
    if host_part.contains('*') {
        return None;
    }
    if let Some(p) = path_part {
        let prefix = p.split('*').next().unwrap_or("").trim_end_matches('/');
        if prefix.is_empty() {
            Some(format!("https://{host_part}"))
        } else {
            Some(format!("https://{host_part}/{prefix}"))
        }
    } else {
        Some(format!("https://{trimmed}"))
    }
}

/// Returns `https://{host}` for a route pattern when the host has no wildcard.
/// Use this as the base origin for [`wait_for_health`] so absolute `health_path` values are not
/// double-prefixed onto exact route paths.
pub fn route_origin_if_non_wildcard(pattern: &str) -> Option<String> {
    let trimmed = pattern.trim();
    let host_part = trimmed.split('/').next().unwrap_or(trimmed);
    if host_part.is_empty() || host_part.contains('*') {
        return None;
    }
    Some(format!("https://{host_part}"))
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    if !pattern.contains('*') {
        return text == pattern;
    }
    let parts: Vec<&str> = pattern.split('*').collect();
    let first = parts[0];
    if !text.starts_with(first) {
        return false;
    }
    let mut remainder = &text[first.len()..];
    for middle in &parts[1..parts.len() - 1] {
        if middle.is_empty() {
            continue;
        }
        let Some(pos) = remainder.find(middle) else {
            return false;
        };
        remainder = &remainder[pos + middle.len()..];
    }
    let last = parts[parts.len() - 1];
    remainder.ends_with(last)
}

/// Returns whether a validated Worker route `pattern` covers an absolute `health_path`
/// (starting with `/`). Wildcard-host routes return `false`. Supports arbitrary mid-path `*`.
pub fn route_covers_path(pattern: &str, health_path: &str) -> bool {
    let trimmed = pattern.trim();
    let (host_part, path_part) = match trimmed.split_once('/') {
        Some((h, p)) => (h, Some(p)),
        None => (trimmed, None),
    };
    if host_part.contains('*') {
        return false;
    }
    let Some(raw_path) = path_part else {
        return true;
    };
    let route_path = format!("/{raw_path}");
    if route_path == "/*" {
        return true;
    }
    wildcard_match(&route_path, health_path)
}

/// Validates and normalizes an optional [`WorkerAttachment`], returning the base hostname needed
/// for Cloudflare zone lookup.
pub fn normalize_attachment(
    attachment: Option<&WorkerAttachment>,
) -> Result<(Option<WorkerAttachment>, Option<String>), DeployError> {
    let Some(att) = attachment else {
        return Ok((None, None));
    };
    match att {
        WorkerAttachment::CustomDomain { hostname, zone_id, environment } => {
            let clean_host = validate_hostname(hostname)?;
            let clean_zone = zone_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(validate_zone_id)
                .transpose()?
                .map(str::to_owned);
            let clean_env = environment
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(validate_worker_environment)
                .transpose()?;
            Ok((
                Some(WorkerAttachment::CustomDomain {
                    hostname: clean_host.clone(),
                    zone_id: clean_zone,
                    environment: clean_env,
                }),
                Some(clean_host),
            ))
        }
        WorkerAttachment::Route { pattern, zone_id } => {
            let clean_pattern = validate_route_pattern(pattern)?;
            let clean_zone = zone_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(validate_zone_id)
                .transpose()?
                .map(str::to_owned);
            let host = extract_route_hostname(&clean_pattern)?;
            Ok((
                Some(WorkerAttachment::Route { pattern: clean_pattern, zone_id: clean_zone }),
                Some(host),
            ))
        }
    }
}

fn validate_fixed_d1_uuids(
    bundle: &Bundle,
    script_name: &str,
    expected_uuid: Option<&str>,
) -> Result<(), DeployError> {
    let check_value = |val: Option<&Value>| -> Result<(), DeployError> {
        let Some(raw) = val.and_then(Value::as_str) else {
            return Ok(());
        };
        if let Ok(valid_uuid) = crate::cloudflare::validate_d1_database_id(raw) {
            match expected_uuid {
                Some(want) if valid_uuid.eq_ignore_ascii_case(want) => {}
                Some(want) => {
                    return Err(DeployError::Local(format!(
                        "Worker {script_name} bundle hardcodes D1 UUID {valid_uuid}, conflicting with room D1 {want}"
                    )));
                }
                None => {
                    return Err(DeployError::Local(format!(
                        "Worker {script_name} bundle hardcodes D1 UUID {valid_uuid}, conflicting with newly provisioned room D1"
                    )));
                }
            }
        }
        Ok(())
    };
    if let Some(bindings) = bundle.metadata.get("bindings").and_then(Value::as_array) {
        for item in bindings {
            if item.get("type").and_then(Value::as_str) == Some("d1") {
                check_value(item.get("id"))?;
            }
        }
    }
    if let Some(dbs) = bundle.metadata.get("d1_databases").and_then(Value::as_array) {
        for db in dbs {
            check_value(db.get("database_id").or_else(|| db.get("id")))?;
        }
    }
    Ok(())
}

/// Validates every input, pre-checks bundle upload forms, resolves account/zone/quota state, and
/// builds a secret-free approval summary before any mutating Cloudflare request runs.
pub async fn preflight_room_deploy<'a>(
    api: &Api<'_>,
    plan: &'a RoomDeployPlan<'a>,
) -> Result<PreparedRoomDeploy<'a>, DeployError> {
    if plan.web.role != RoomWorkerRole::Web {
        return Err(DeployError::Local(String::from(
            "plan.web must have role RoomWorkerRole::Web",
        )));
    }
    if plan.mcp.role != RoomWorkerRole::Mcp {
        return Err(DeployError::Local(String::from(
            "plan.mcp must have role RoomWorkerRole::Mcp",
        )));
    }
    if let Some(ref backup) = plan.backup
        && backup.role != RoomWorkerRole::Backup
    {
        return Err(DeployError::Local(String::from(
            "plan.backup must have role RoomWorkerRole::Backup",
        )));
    }

    let acct = validate_account_id(&plan.account_id)?.to_owned();
    let d1_name = plan.d1_name.as_deref().map(validate_d1_name).transpose()?;
    let signing_kid = validate_pq_kid(plan.signing_kid.as_deref().unwrap_or(DEFAULT_SIGNING_KID))?;
    let kem_kid = validate_pq_kid(plan.kem_kid.as_deref().unwrap_or(DEFAULT_KEM_KID))?;

    let mut kv_namespaces = Vec::with_capacity(plan.kv_namespaces.len());
    let mut seen_kv_bindings = HashSet::new();
    let mut seen_kv_titles = HashSet::new();
    for spec in &plan.kv_namespaces {
        let binding = validate_worker_binding_name(&spec.binding)
            .map_err(|e| DeployError::Local(e.to_string()))?
            .to_owned();
        let title = validate_kv_namespace_title(&spec.title)?;
        if !seen_kv_bindings.insert(binding.clone()) {
            return Err(DeployError::Local(format!(
                "Duplicate KV namespace binding in room plan: {binding}"
            )));
        }
        if !seen_kv_titles.insert(title.clone()) {
            return Err(DeployError::Local(format!(
                "Duplicate KV namespace title in room plan: {title}"
            )));
        }
        kv_namespaces.push(RoomKvSpec { binding, title });
    }

    let mut r2_buckets = Vec::with_capacity(plan.r2_buckets.len());
    let mut seen_buckets = HashSet::new();
    for raw_bucket in &plan.r2_buckets {
        let clean = validate_r2_bucket_name(raw_bucket)?;
        if seen_buckets.insert(clean.clone()) {
            r2_buckets.push(clean);
        }
    }

    let mut worker_plans: Vec<&'a RoomWorkerPlan<'a>> = vec![&plan.web, &plan.mcp];
    if let Some(ref backup) = plan.backup {
        worker_plans.push(backup);
    }

    let mut seen_scripts = HashSet::new();
    let mut seen_custom_domains = HashSet::new();
    let mut seen_routes = HashSet::new();
    let mut seen_migrations: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let mut combined_migrations = Vec::new();
    let mut prepared_workers = Vec::with_capacity(worker_plans.len());
    let mut total_adding_crons = 0usize;
    let mut any_ai = false;

    for wplan in worker_plans {
        let script_name = validate_script_name(&wplan.script_name)?;
        if !seen_scripts.insert(script_name.clone()) {
            return Err(DeployError::Local(format!(
                "Duplicate Worker script name in room plan: {script_name}"
            )));
        }
        let workers_ai_binding =
            resolve_worker_ai(wplan.bundle, wplan.workers_ai_binding.as_deref())?;
        if workers_ai_binding.is_some() {
            any_ai = true;
        }
        let artifacts_bindings = resolve_worker_artifacts(wplan.bundle, &wplan.artifacts_bindings)?;
        let health_path = validate_health_path(wplan.health_path.as_deref())?;

        let mut kv_names = Vec::with_capacity(wplan.kv_binding_names.len());
        let mut placeholder_kvs = Vec::with_capacity(wplan.kv_binding_names.len());
        for raw_name in &wplan.kv_binding_names {
            let clean = validate_worker_binding_name(raw_name)
                .map_err(|e| DeployError::Local(e.to_string()))?
                .to_owned();
            if !seen_kv_bindings.contains(&clean) {
                return Err(DeployError::Local(format!(
                    "Worker {} references unknown KV binding {clean}",
                    script_name
                )));
            }
            if !kv_names.contains(&clean) {
                placeholder_kvs.push(KvBinding {
                    name: clean.clone(),
                    namespace_id: String::from(PLACEHOLDER_KV_ID),
                });
                kv_names.push(clean);
            }
        }

        for (name, val) in &wplan.extra_secrets {
            validate_secret_name(name)?;
            if val.trim().is_empty() {
                return Err(DeployError::Local(format!("Secret value for {name} cannot be empty")));
            }
        }

        let generated_kinds = if plan.mint_pq_secrets {
            wplan
                .generated_secrets
                .clone()
                .unwrap_or_else(|| wplan.role.default_generated_secrets())
        } else {
            Vec::new()
        };

        // Pre-validate upload metadata, module/migration hashes, and multipart body before approval.
        let preflight_d1 =
            if wplan.bind_d1 && d1_name.is_some() { Some(PLACEHOLDER_D1_UUID) } else { None };
        wplan
            .bundle
            .form_with(&UploadBindings {
                database_id: preflight_d1,
                ai_binding: workers_ai_binding.as_deref(),
                artifacts_bindings: &artifacts_bindings,
                kv_bindings: &placeholder_kvs,
            })
            .map_err(|e| DeployError::Local(e.to_string()))?;

        // Build validated deduplicated migration plan and reject same-name SQL conflicts.
        if wplan.bind_d1 && d1_name.is_some() {
            for mig in &wplan.bundle.migrations {
                let norm_hash = mig.sha256.to_ascii_lowercase();
                if let Some(existing_hash) = seen_migrations.get(&mig.name) {
                    if existing_hash != &norm_hash {
                        return Err(DeployError::Local(format!(
                            "Conflicting D1 migration {} across room bundles",
                            mig.name
                        )));
                    }
                } else {
                    seen_migrations.insert(mig.name.clone(), norm_hash);
                    combined_migrations.push(crate::cloudflare::D1Migration {
                        name: mig.name.clone(),
                        sql: mig.sql.clone(),
                    });
                }
            }
        }

        let (attachment, host_for_zone) = normalize_attachment(wplan.attachment.as_ref())?;
        if !wplan.skip_health_check && !wplan.enable_workers_dev {
            let has_probe_target = match attachment.as_ref() {
                Some(WorkerAttachment::CustomDomain { .. }) => true,
                Some(WorkerAttachment::Route { pattern, .. }) => {
                    route_covers_path(pattern, &health_path)
                }
                None => false,
            };
            if !has_probe_target {
                return Err(DeployError::Local(format!(
                    "Worker {script_name} has no reachable HTTPS URL covering {health_path} for health check"
                )));
            }
        }
        let explicit_zone = match attachment.as_ref() {
            Some(WorkerAttachment::CustomDomain { zone_id, .. })
            | Some(WorkerAttachment::Route { zone_id, .. }) => zone_id.clone(),
            None => None,
        };
        let resolved_zone_id = match (explicit_zone, host_for_zone) {
            (Some(z), _) => Some(z),
            (None, Some(host)) => {
                let zone = api.find_zone_for_hostname(&acct, &host).await?.ok_or_else(|| {
                    DeployError::Refused(format!("No Cloudflare zone matched hostname {host}"))
                })?;
                Some(zone.id)
            }
            (None, None) => None,
        };

        match attachment.as_ref() {
            Some(WorkerAttachment::CustomDomain { hostname, .. }) => {
                if !seen_custom_domains.insert(hostname.clone()) {
                    return Err(DeployError::Local(format!(
                        "Duplicate custom domain {hostname} across room workers"
                    )));
                }
            }
            Some(WorkerAttachment::Route { pattern, .. }) => {
                if let Some(ref zid) = resolved_zone_id
                    && !seen_routes.insert((zid.clone(), pattern.clone()))
                {
                    return Err(DeployError::Local(format!(
                        "Duplicate route pattern {pattern} in zone {zid} across room workers"
                    )));
                }
            }
            None => {}
        }

        let existing_secrets = api.script_secret_names(&acct, &script_name).await?;
        let replaces_existing = existing_secrets.is_some();
        total_adding_crons = total_adding_crons.saturating_add(wplan.adding_crons);

        prepared_workers.push(PreparedWorker {
            plan: wplan,
            script_name,
            workers_ai_binding,
            artifacts_bindings,
            kv_binding_names: kv_names,
            attachment,
            resolved_zone_id,
            health_path,
            replaces_existing,
            existing_secret_names: existing_secrets.unwrap_or_default(),
            generated_kinds,
        });
    }
    combined_migrations.sort_by(|a, b| a.name.cmp(&b.name));

    let existing_d1 = match d1_name.as_deref() {
        Some(name) => api.find_d1(&acct, name).await?,
        None => None,
    };
    if d1_name.is_some() {
        let expected_uuid = existing_d1.as_ref().map(|d| d.uuid.as_str());
        for w in &prepared_workers {
            if w.plan.bind_d1 {
                validate_fixed_d1_uuids(w.plan.bundle, &w.script_name, expected_uuid)?;
            }
        }
    }

    // Preserve existing PQ secrets only when every required binding is already present; mint on
    // genuine first-time PQ setup (zero existing PQ bindings across all workers) or explicit
    // rotate_pq_secrets.
    let mut preserving_existing_pq_secrets = false;
    let existing_room_pq_bindings: usize = prepared_workers
        .iter()
        .flat_map(|w| w.existing_secret_names.iter())
        .filter(|name| RoomSecretKind::is_known_name(name))
        .count();
    let will_mint_pq_secrets = if plan.mint_pq_secrets {
        let mut total_required = 0usize;
        let mut total_present = 0usize;
        for w in &prepared_workers {
            if w.generated_kinds.is_empty() {
                continue;
            }
            total_required = total_required.saturating_add(w.generated_kinds.len());
            for kind in &w.generated_kinds {
                if w.existing_secret_names.iter().any(|name| name == kind.as_str()) {
                    total_present = total_present.saturating_add(1);
                }
            }
        }
        if total_required == 0 {
            false
        } else if plan.rotate_pq_secrets {
            true
        } else if total_present == total_required {
            preserving_existing_pq_secrets = true;
            false
        } else if total_present == 0 && existing_room_pq_bindings == 0 {
            true
        } else {
            return Err(DeployError::Local(format!(
                "Existing room has partial PQ secrets ({total_present}/{total_required} requested bindings present; {existing_room_pq_bindings} total room PQ bindings found); pass rotatePqSecrets: true to rotate all or mintPqSecrets: false to preserve existing secrets"
            )));
        }
    } else {
        false
    };

    if will_mint_pq_secrets {
        let any_generates_verify = prepared_workers
            .iter()
            .any(|w| w.generated_kinds.contains(&RoomSecretKind::PqVerifyKeysV2));
        let any_generates_signing = prepared_workers
            .iter()
            .any(|w| w.generated_kinds.contains(&RoomSecretKind::PqSigningSeedV2));
        if any_generates_verify && !any_generates_signing {
            return Err(DeployError::Local(String::from(
                "Cannot mint PQ_VERIFY_KEYS_V2 without also pushing matching PQ_SIGNING_SEED_V2 to a signing worker",
            )));
        }
        for w in &prepared_workers {
            for (name, _) in &w.plan.extra_secrets {
                let clean = name.trim();
                if w.generated_kinds.iter().any(|k| k.as_str() == clean) {
                    return Err(DeployError::Local(format!(
                        "Worker {} cannot pass extra_secret {clean} when mintPqSecrets generates it",
                        w.script_name
                    )));
                }
            }
        }
    } else {
        for w in &mut prepared_workers {
            w.generated_kinds.clear();
        }
    }

    let adding_d1 = usize::from(d1_name.is_some() && existing_d1.is_none());
    let adding_workers = prepared_workers.iter().filter(|w| !w.replaces_existing).count();

    let mut existing_kvs = Vec::with_capacity(kv_namespaces.len());
    for spec in &kv_namespaces {
        let found = api.find_kv_namespace(&acct, &spec.title).await?;
        existing_kvs.push(json!({
            "binding": spec.binding,
            "title": spec.title,
            "reusesExisting": found.is_some(),
        }));
    }

    let mut limits = api
        .check_free_plan_limits_multi(&acct, adding_workers, adding_d1, total_adding_crons)
        .await?;
    if any_ai {
        limits.warnings.push(String::from(WORKERS_AI_BILLING_NOTE));
    }
    if will_mint_pq_secrets
        && plan.rotate_pq_secrets
        && prepared_workers.iter().any(|w| w.replaces_existing)
    {
        limits.warnings.push(String::from(
            "Rotating PQ secrets (PASSWORD_PEPPER, ML-DSA-65 seed, ML-KEM-768 seed) will invalidate existing passwords, sessions, and TOTP envelopes",
        ));
    }

    let workers_summary: Vec<Value> = prepared_workers
        .iter()
        .map(|w| {
            let mut secret_names: Vec<&str> = Vec::new();
            for (k, _) in &w.plan.extra_secrets {
                if !secret_names.contains(&k.as_str()) {
                    secret_names.push(k.as_str());
                }
            }
            for kind in &w.generated_kinds {
                let s = kind.as_str();
                if !secret_names.contains(&s) {
                    secret_names.push(s);
                }
            }
            json!({
                "role": w.plan.role.as_str(),
                "scriptName": w.script_name,
                "manifestSha256": w.plan.bundle.manifest_sha256,
                "replacesExistingWorker": w.replaces_existing,
                "bindsD1": w.plan.bind_d1 && d1_name.is_some(),
                "kvBindings": w.kv_binding_names,
                "workersAiBinding": w.workers_ai_binding,
                "artifactsBindings": w.artifacts_bindings,
                "attachment": w.attachment,
                "enableWorkersDev": w.plan.enable_workers_dev,
                "migrationCount": if w.plan.bind_d1 && d1_name.is_some() { w.plan.bundle.migrations.len() } else { 0 },
                "healthPath": w.health_path,
                "secretNames": secret_names,
            })
        })
        .collect();

    let summary = json!({
        "action": "cf_deploy_room",
        "accountId": acct,
        "d1DatabaseName": d1_name,
        "reusesExistingD1": existing_d1.is_some(),
        "kvNamespaces": existing_kvs,
        "r2Buckets": r2_buckets,
        "mintPqSecrets": will_mint_pq_secrets,
        "rotatePqSecrets": plan.rotate_pq_secrets,
        "preservingExistingPqSecrets": preserving_existing_pq_secrets,
        "signingKid": if will_mint_pq_secrets { Some(&signing_kid) } else { None },
        "kemKid": if will_mint_pq_secrets { Some(&kem_kid) } else { None },
        "workers": workers_summary,
        "warnings": limits.warnings,
    });

    Ok(PreparedRoomDeploy {
        account_id: acct,
        d1_name,
        kv_namespaces,
        r2_buckets,
        combined_migrations,
        workers: prepared_workers,
        mint_pq_secrets: will_mint_pq_secrets,
        rotate_pq_secrets: plan.rotate_pq_secrets,
        signing_kid,
        kem_kid,
        health_tries: plan.health_tries.max(1),
        health_gap: plan.health_gap,
        summary,
    })
}

/// Provisions shared resources, mints native-only PQ secrets, uploads Workers, pushes secrets,
/// attaches custom domains/routes, and runs health checks for an approved room deployment.
pub async fn execute_room_deploy_approved(
    api: &Api<'_>,
    prepared: PreparedRoomDeploy<'_>,
) -> Result<RoomDeployExecution, DeployError> {
    let acct = &prepared.account_id;

    // Revalidate pre-approval inventory on first-time PQ minting so a stale approval cannot
    // silently rotate secrets written by a concurrent setup before this execution began.
    if prepared.mint_pq_secrets && !prepared.rotate_pq_secrets {
        for w in &prepared.workers {
            if let Some(existing) = api.script_secret_names(acct, &w.script_name).await?
                && existing.iter().any(|name| RoomSecretKind::is_known_name(name))
            {
                return Err(DeployError::Refused(format!(
                    "Worker {} already has PQ secrets since preflight; aborting stale first-time setup to avoid silent rotation (re-run deploy to preserve existing secrets or pass rotatePqSecrets: true)",
                    w.script_name
                )));
            }
        }
    }

    let d1_id = match prepared.d1_name.as_deref() {
        Some(name) => Some(api.ensure_d1_database(acct, name).await?.uuid),
        None => None,
    };

    let mut provisioned_kvs = Vec::with_capacity(prepared.kv_namespaces.len());
    for spec in &prepared.kv_namespaces {
        let ns = api.ensure_kv_namespace(acct, &spec.title).await?;
        provisioned_kvs.push(ProvisionedKv {
            binding: spec.binding.clone(),
            title: ns.title,
            id: ns.id,
        });
    }

    let mut provisioned_r2 = Vec::with_capacity(prepared.r2_buckets.len());
    for bucket in &prepared.r2_buckets {
        let ensured = api.ensure_r2_bucket(acct, bucket).await?;
        provisioned_r2.push(ensured);
    }

    // Apply pre-validated, deduplicated ordered D1 migrations once across the room.
    if let Some(ref uuid) = d1_id
        && !prepared.combined_migrations.is_empty()
    {
        api.apply_d1_migrations(acct, uuid, &prepared.combined_migrations).await?;
    }

    let minted_secrets = if prepared.mint_pq_secrets {
        Some(RoomSecretBundle::generate(Some(&prepared.signing_kid), Some(&prepared.kem_kid))?)
    } else {
        None
    };

    let mut web_outcome = None;
    let mut mcp_outcome = None;
    let mut backup_outcome = None;
    let mut uploaded_any = false;

    for w in prepared.workers {
        let kv_bindings: Vec<KvBinding> = w
            .kv_binding_names
            .iter()
            .filter_map(|name| {
                provisioned_kvs
                    .iter()
                    .find(|kv| &kv.binding == name)
                    .map(|kv| KvBinding { name: kv.binding.clone(), namespace_id: kv.id.clone() })
            })
            .collect();
        let bound_d1 = if w.plan.bind_d1 { d1_id.as_deref() } else { None };
        let (content_type, body) = w
            .plan
            .bundle
            .form_with(&UploadBindings {
                database_id: bound_d1,
                ai_binding: w.workers_ai_binding.as_deref(),
                artifacts_bindings: &w.artifacts_bindings,
                kv_bindings: &kv_bindings,
            })
            .map_err(|e| DeployError::Local(e.to_string()))?;

        if let Err(err) = api.upload_script(acct, &w.script_name, &content_type, body).await {
            return Err(if uploaded_any { half_done("worker-upload")(err) } else { err });
        }
        uploaded_any = true;

        let mut pair_refs: Vec<(&str, &str)> = Vec::new();
        for (k, v) in &w.plan.extra_secrets {
            pair_refs.push((k.as_str(), v.as_str()));
        }
        if let Some(ref bundle) = minted_secrets {
            for (name, val) in bundle.secrets_for_kinds(&w.generated_kinds) {
                if !pair_refs.iter().any(|(existing, _)| *existing == name) {
                    pair_refs.push((name, val));
                }
            }
        }
        let applied_secrets = if pair_refs.is_empty() {
            Vec::new()
        } else {
            api.set_secrets(acct, &w.script_name, &pair_refs)
                .await
                .map_err(half_done("app-secret"))?
        };

        let attached = match w.attachment {
            Some(WorkerAttachment::CustomDomain { hostname, environment, .. }) => {
                let dom = api
                    .attach_custom_domain(
                        acct,
                        &w.script_name,
                        &hostname,
                        w.resolved_zone_id.as_deref(),
                        environment.as_deref(),
                    )
                    .await
                    .map_err(half_done("custom-domain"))?;
                Some(AttachedTarget::CustomDomain(dom))
            }
            Some(WorkerAttachment::Route { pattern, .. }) => {
                let route = api
                    .ensure_worker_route(
                        acct,
                        w.resolved_zone_id.as_deref(),
                        &pattern,
                        &w.script_name,
                    )
                    .await
                    .map_err(half_done("route"))?;
                Some(AttachedTarget::Route(route))
            }
            None => None,
        };

        let workers_dev_url = if w.plan.enable_workers_dev {
            Some(api.enable_subdomain(acct, &w.script_name).await.map_err(half_done("address"))?)
        } else {
            None
        };

        let primary_url = match attached.as_ref() {
            Some(AttachedTarget::CustomDomain(d)) => Some(format!("https://{}", d.hostname)),
            Some(AttachedTarget::Route(r)) => route_url_if_non_wildcard(&r.pattern),
            None => None,
        }
        .or_else(|| workers_dev_url.clone());

        let health_base_origin = match attached.as_ref() {
            Some(AttachedTarget::CustomDomain(d)) => Some(format!("https://{}", d.hostname)),
            Some(AttachedTarget::Route(r)) if route_covers_path(&r.pattern, &w.health_path) => {
                route_origin_if_non_wildcard(&r.pattern)
            }
            _ => None,
        }
        .or_else(|| workers_dev_url.clone());

        if !w.plan.skip_health_check
            && let Some(ref origin) = health_base_origin
        {
            wait_for_health(
                api.http,
                origin,
                &w.health_path,
                None,
                prepared.health_tries,
                prepared.health_gap,
            )
            .await
            .map_err(|msg| half_done("health")(DeployError::Network(msg)))?;
        }

        let outcome = RoomWorkerOutcome {
            role: w.plan.role,
            script_name: w.script_name,
            worker_url: primary_url,
            workers_dev_url,
            attachment: attached,
            workers_ai_binding: w.workers_ai_binding,
            artifacts_bindings: w.artifacts_bindings,
            kv_bindings,
            applied_secrets,
        };

        match w.plan.role {
            RoomWorkerRole::Web => web_outcome = Some(outcome),
            RoomWorkerRole::Mcp => mcp_outcome = Some(outcome),
            RoomWorkerRole::Backup => backup_outcome = Some(outcome),
        }
    }

    let pq_secrets = minted_secrets.as_ref().map(RoomSecretBundle::metadata);
    let outcome = RoomDeployOutcome {
        account_id: prepared.account_id,
        d1_id,
        kv_namespaces: provisioned_kvs,
        r2_buckets: provisioned_r2,
        web: web_outcome
            .ok_or_else(|| DeployError::Local(String::from("Missing web worker outcome")))?,
        mcp: mcp_outcome
            .ok_or_else(|| DeployError::Local(String::from("Missing mcp worker outcome")))?,
        backup: backup_outcome,
        pq_secrets,
    };

    Ok(RoomDeployExecution { outcome, minted_secrets })
}

/// Preflights a room deployment, gates execution behind a SHA-256 [`ApprovalGate`] ticket, and
/// executes the approved deployment only when `drive_approval` confirms the matching digest.
pub async fn deploy_room_with_approval<F, Fut>(
    api: &Api<'_>,
    gate: &ApprovalGate,
    plan: &RoomDeployPlan<'_>,
    drive_approval: F,
) -> Result<RoomDeployExecution, DeployError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: Future<Output = ()>,
{
    let prepared = preflight_room_deploy(api, plan).await?;
    let pretty = serde_json::to_string_pretty(&prepared.summary)
        .map_err(|e| DeployError::Local(e.to_string()))?;
    let ticket = gate.open(pretty);
    let view = gate
        .view(&ticket.label)
        .ok_or_else(|| DeployError::Local(String::from("Approval ticket missing after open")))?;
    let label = ticket.label.clone();
    drive_approval(label.clone(), view.digest).await;
    let approved = ticket.receiver.await.unwrap_or(false);
    if !approved {
        gate.cancel(&label);
        return Err(DeployError::Refused(String::from(
            "Room deploy approval cancelled or digest mismatch",
        )));
    }
    execute_room_deploy_approved(api, prepared).await
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        future::Future,
        net::Ipv4Addr,
        sync::{Arc, Mutex},
    };

    use base64::engine::general_purpose::STANDARD;
    use ml_dsa::Signer;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };

    use super::*;
    use crate::{
        bundle::{MigrationFile, Module},
        cloudflare::RetryPolicy,
    };

    const ACCOUNT: &str = "0123456789abcdef0123456789abcdef";
    const D1_UUID: &str = "11111111-2222-4333-8444-555555555555";
    const KV_ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const ZONE_ID: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const BEARER: &str = "cf-fictional-room-bearer";

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    fn test_bundle(script_tag: &str, migrations: Vec<MigrationFile>, metadata: Value) -> Bundle {
        let code =
            format!("export default {{ fetch() {{ return new Response('{script_tag}'); }} }};");
        let mut bundle = Bundle {
            main_module: String::from("index.mjs"),
            modules: vec![Module {
                name: String::from("index.mjs"),
                content_type: String::from("application/javascript+module"),
                content_base64: STANDARD.encode(code.as_bytes()),
                sha256: sha256_hex(code.as_bytes()),
            }],
            metadata,
            migrations,
            manifest_sha256: String::new(),
        };
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();
        bundle
    }

    #[derive(Debug, Clone)]
    struct Seen {
        method: String,
        target: String,
        body: String,
    }

    struct MockReply {
        status: &'static str,
        body: String,
    }

    impl MockReply {
        fn json(status: &'static str, body: impl Into<String>) -> Self {
            Self { status, body: body.into() }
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
                        body: String::from_utf8_lossy(&bytes[end + 4..end + 4 + len]).into_owned(),
                    };
                }
            }
            let n = stream.read(&mut chunk).await.unwrap();
            if n == 0 {
                panic!("unexpected EOF while reading mock request");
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
                let hdr = format!(
                    "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    reply.status,
                    reply.body.len()
                );
                sock.write_all(hdr.as_bytes()).await.unwrap();
                sock.write_all(reply.body.as_bytes()).await.unwrap();
            }
        });
        (base, seen, handle)
    }

    fn fast_api<'a>(http: &'a reqwest::Client, base: &'a str) -> Api<'a> {
        let mut api = Api::with_base(http, base, BEARER);
        api.retry = RetryPolicy {
            max_retries: 1,
            default_delay: Duration::from_millis(1),
            max_delay: Duration::from_millis(2),
        };
        api
    }

    #[test]
    fn pq_secret_bundle_mints_valid_seeds_round_trips_mldsa65_and_redacts_debug() {
        let signing_seed = [7u8; 32];
        let kem_seed = [9u8; 64];
        let pepper = [5u8; 32];
        let bundle = RoomSecretBundle::from_raw_seeds(
            signing_seed,
            kem_seed,
            pepper,
            "dsa-room-1",
            "kem-room-1",
        )
        .unwrap();

        let web_pairs = bundle.secrets_for_kinds(&RoomWorkerRole::Web.default_generated_secrets());
        assert_eq!(web_pairs.len(), 4);
        let dsa_b64 = web_pairs[0].1;
        let kem_b64 = web_pairs[1].1;
        let pepper_b64 = web_pairs[2].1;
        let jwks_str = web_pairs[3].1;
        assert_eq!(URL_SAFE_NO_PAD.decode(dsa_b64).unwrap().len(), 32);
        assert_eq!(URL_SAFE_NO_PAD.decode(kem_b64).unwrap().len(), 64);
        assert_eq!(URL_SAFE_NO_PAD.decode(pepper_b64).unwrap().len(), 32);

        // Least privilege: MCP receives PQ_VERIFY_KEYS_V2 only; backup receives none.
        let mcp_pairs = bundle.secrets_for_kinds(&RoomWorkerRole::Mcp.default_generated_secrets());
        assert_eq!(mcp_pairs.len(), 1);
        assert_eq!(mcp_pairs[0].0, SECRET_PQ_VERIFY_KEYS_V2);
        assert!(
            bundle
                .secrets_for_kinds(&RoomWorkerRole::Backup.default_generated_secrets())
                .is_empty()
        );

        // Public JWKS parses cleanly and verifies a real FIPS 204 ML-DSA-65 v2 assertion.
        let sk = SigningKey::<MlDsa65>::from_seed(&Seed::from(signing_seed));
        let now = 1_767_000_000i64;
        let payload = json!({
            "sub": "member-room-1",
            "iss": "https://room.example.org",
            "aud": "https://mcp.example.org",
            "emailVerified": true,
            "email": "user@example.org",
            "displayName": "Room User",
            "scopes": ["openid"],
            "jti": "jti-room-1",
            "iat": now,
            "exp": now + 300
        });
        let p_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let input = format!("v2.dsa-room-1.{p_b64}");
        let sig = URL_SAFE_NO_PAD.encode(sk.sign(input.as_bytes()).encode().as_slice());
        let assertion = format!("{input}.{sig}");
        let keyring = bundle.build_ml_dsa65_keyring().unwrap();
        let mut opts = pq_auth_native::VerifyAssertionOptions::new(
            "https://room.example.org",
            &["https://mcp.example.org"],
        );
        opts.now_seconds = Some(now);
        let verified = pq_auth_native::verify_v2_assertion(&assertion, &keyring, &opts).unwrap();
        assert_eq!(verified.claims.sub, "member-room-1");

        // Debug and metadata never expose any secret values.
        let dbg = format!("{bundle:?}");
        let meta_json = serde_json::to_string(&bundle.metadata()).unwrap();
        for secret in [dsa_b64, kem_b64, pepper_b64, jwks_str] {
            assert!(!dbg.contains(secret));
            assert!(!meta_json.contains(secret));
        }

        // build_pq_auth_config validates cleanly in native memory.
        let cfg = bundle
            .build_pq_auth_config(
                SessionConfig::new(
                    "https://room.example.org",
                    "https://room.example.org/authorize",
                    "https://room.example.org/token",
                    "org.example.room",
                    "https://mcp.example.org",
                ),
                vec![String::from("https://mcp.example.org")],
                None,
                false,
                None,
            )
            .unwrap();
        assert!(cfg.jwks_json.is_some());

        // Random generation produces distinct valid bundles.
        let r1 = RoomSecretBundle::generate(None, None).unwrap();
        let r2 = RoomSecretBundle::generate(None, None).unwrap();
        assert_ne!(r1.metadata().verify_key_sha256, r2.metadata().verify_key_sha256);

        // Route URL, origin, and path coverage helpers.
        assert_eq!(
            route_url_if_non_wildcard("api.example.org/mcp/*").as_deref(),
            Some("https://api.example.org/mcp")
        );
        assert_eq!(
            route_url_if_non_wildcard("api.example.org/v1").as_deref(),
            Some("https://api.example.org/v1")
        );
        assert_eq!(
            route_url_if_non_wildcard("mcp.example.org/*").as_deref(),
            Some("https://mcp.example.org")
        );
        assert_eq!(route_url_if_non_wildcard("*.example.org/*"), None);
        assert_eq!(
            route_origin_if_non_wildcard("mcp.example.org/mcp").as_deref(),
            Some("https://mcp.example.org")
        );
        assert!(route_covers_path("mcp.example.org/mcp", "/mcp"));
        assert!(!route_covers_path("mcp.example.org/mcp", "/api/health"));
        assert!(route_covers_path("mcp.example.org/api/*", "/api/health"));
        assert!(!route_covers_path("mcp.example.org/api/*", "/other"));
        assert!(route_covers_path("mcp.example.org/*", "/anything"));
        assert!(!route_covers_path("*.example.org/*", "/health"));
        assert!(route_covers_path("mcp.example.org/api/*/health", "/api/v1/health"));
        assert!(!route_covers_path("mcp.example.org/api/*/health", "/api/other"));
    }

    #[test]
    fn preflight_rejects_swapped_roles_conflicts_and_preserves_secrets_on_redeploy() {
        run(async {
            let mig_a = MigrationFile {
                name: String::from("0001_init.sql"),
                sql: String::from("CREATE TABLE a (id INT);"),
                sha256: sha256_hex(b"CREATE TABLE a (id INT);"),
            };
            let mig_b = MigrationFile {
                name: String::from("0001_init.sql"),
                sql: String::from("CREATE TABLE b (id INT);"),
                sha256: sha256_hex(b"CREATE TABLE b (id INT);"),
            };
            let b_a = test_bundle("web", vec![mig_a], json!({}));
            let b_b = test_bundle("mcp", vec![mig_b], json!({}));
            let empty_b = test_bundle("empty", Vec::new(), json!({}));
            let fixed_d1_b = test_bundle(
                "fixed",
                Vec::new(),
                json!({ "d1_databases": [{ "binding": "DB", "database_id": "99999999-8888-4777-8666-555555555555" }] }),
            );
            let http = reqwest::Client::new();
            let dead_api = fast_api(&http, "http://127.0.0.1:9");

            let base_worker = |role, name: &str, bundle| RoomWorkerPlan {
                role,
                script_name: name.to_owned(),
                bundle,
                bind_d1: false,
                kv_binding_names: Vec::new(),
                workers_ai_binding: None,
                artifacts_bindings: Vec::new(),
                attachment: None,
                enable_workers_dev: true,
                health_path: None,
                skip_health_check: true,
                extra_secrets: Vec::new(),
                generated_secrets: None,
                adding_crons: 0,
            };

            // 1. Swapped roles rejected before any network call.
            let swapped = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: base_worker(RoomWorkerRole::Mcp, "room-web", &empty_b),
                mcp: base_worker(RoomWorkerRole::Web, "room-mcp", &empty_b),
                backup: None,
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            assert!(matches!(
                preflight_room_deploy(&dead_api, &swapped).await,
                Err(DeployError::Local(_))
            ));

            // 2. Conflicting D1 migration SQL rejected before approval.
            let (base_mig, _, h_mig) = mock_server(vec![MockReply::json(
                "404 Not Found",
                r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
            )])
            .await;
            let mig_api = fast_api(&http, &base_mig);
            let mut web_mig = base_worker(RoomWorkerRole::Web, "room-web", &b_a);
            web_mig.bind_d1 = true;
            let mut mcp_mig = base_worker(RoomWorkerRole::Mcp, "room-mcp", &b_b);
            mcp_mig.bind_d1 = true;
            let mig_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: Some(String::from("room_db")),
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: web_mig,
                mcp: mcp_mig,
                backup: None,
                mint_pq_secrets: false,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            assert!(matches!(
                preflight_room_deploy(&mig_api, &mig_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("Conflicting D1 migration")
            ));
            h_mig.await.unwrap();

            // 3. Duplicate route in same zone rejected before approval.
            let mut web_rt = base_worker(RoomWorkerRole::Web, "room-web", &empty_b);
            web_rt.attachment = Some(WorkerAttachment::Route {
                pattern: String::from("room.example.org/*"),
                zone_id: Some(ZONE_ID.to_owned()),
            });
            let mut mcp_rt = base_worker(RoomWorkerRole::Mcp, "room-mcp", &empty_b);
            mcp_rt.attachment = Some(WorkerAttachment::Route {
                pattern: String::from("room.example.org/*"),
                zone_id: Some(ZONE_ID.to_owned()),
            });
            let dup_route_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: web_rt,
                mcp: mcp_rt,
                backup: None,
                mint_pq_secrets: false,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            let (base_dup, _, h_dup) = mock_server(vec![MockReply::json(
                "200 OK",
                r#"{"success":true,"result":{"bindings":[]}}"#,
            )])
            .await;
            let dup_api = fast_api(&http, &base_dup);
            assert!(matches!(
                preflight_room_deploy(&dup_api, &dup_route_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("Duplicate route pattern")
            ));
            h_dup.await.unwrap();

            // 4. Hardcoded conflicting D1 UUID rejected.
            let mut web_fixed = base_worker(RoomWorkerRole::Web, "room-web", &fixed_d1_b);
            web_fixed.bind_d1 = true;
            let fixed_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: Some(String::from("room_db")),
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: web_fixed,
                mcp: base_worker(RoomWorkerRole::Mcp, "room-mcp", &empty_b),
                backup: None,
                mint_pq_secrets: false,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            let (base_d1, _, h_d1) = mock_server(vec![
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":[{{"uuid":"{D1_UUID}","name":"room_db"}}]}}"#
                    ),
                ),
            ])
            .await;
            let d1_api = fast_api(&http, &base_d1);
            assert!(matches!(
                preflight_room_deploy(&d1_api, &fixed_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("hardcodes D1 UUID")
            ));
            h_d1.await.unwrap();

            // 5. Existing room with complete PQ bindings preserves secrets when rotate_pq_secrets == false.
            let redeploy_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: base_worker(RoomWorkerRole::Web, "room-web", &empty_b),
                mcp: base_worker(RoomWorkerRole::Mcp, "room-mcp", &empty_b),
                backup: None,
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            let web_all_secrets = json!({
                "success": true,
                "result": {
                    "bindings": [
                        { "type": "secret_text", "name": "PQ_SIGNING_SEED_V2" },
                        { "type": "secret_text", "name": "PQ_KEM_PRIVATE_SEED_V1" },
                        { "type": "secret_text", "name": "PASSWORD_PEPPER" },
                        { "type": "secret_text", "name": "PQ_VERIFY_KEYS_V2" }
                    ]
                }
            });
            let mcp_verify_secret = json!({
                "success": true,
                "result": {
                    "bindings": [{ "type": "secret_text", "name": "PQ_VERIFY_KEYS_V2" }]
                }
            });
            let (base_re, _, h_re) = mock_server(vec![
                MockReply::json("200 OK", web_all_secrets.to_string()),
                MockReply::json("200 OK", mcp_verify_secret.to_string()),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
            ])
            .await;
            let re_api = fast_api(&http, &base_re);
            let prep_re = preflight_room_deploy(&re_api, &redeploy_plan).await.unwrap();
            assert!(!prep_re.will_mint_pq_secrets());
            assert_eq!(prep_re.summary["preservingExistingPqSecrets"], json!(true));
            h_re.await.unwrap();

            // 5b. Existing room with NO PQ bindings performs genuine first-time minting.
            let (base_first, _, h_first) = mock_server(vec![
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
            ])
            .await;
            let first_api = fast_api(&http, &base_first);
            let prep_first = preflight_room_deploy(&first_api, &redeploy_plan).await.unwrap();
            assert!(prep_first.will_mint_pq_secrets());
            assert!(prep_first.web_generates_signing_seed());
            h_first.await.unwrap();

            // 6. Partial PQ bindings fail closed without rotate_pq_secrets.
            let (base_mix, _, h_mix) = mock_server(vec![
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"bindings":[{"type":"secret_text","name":"PQ_SIGNING_SEED_V2"}]}}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
            ])
            .await;
            let mix_api = fast_api(&http, &base_mix);
            assert!(matches!(
                preflight_room_deploy(&mix_api, &redeploy_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("partial PQ secrets")
            ));
            h_mix.await.unwrap();

            // 6b. Duplicate KV titles across distinct bindings rejected before any network call.
            let dup_kv_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: vec![
                    RoomKvSpec { binding: String::from("KV_A"), title: String::from("same-title") },
                    RoomKvSpec { binding: String::from("KV_B"), title: String::from("same-title") },
                ],
                r2_buckets: Vec::new(),
                web: base_worker(RoomWorkerRole::Web, "room-web", &empty_b),
                mcp: base_worker(RoomWorkerRole::Mcp, "room-mcp", &empty_b),
                backup: None,
                mint_pq_secrets: false,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            assert!(matches!(
                preflight_room_deploy(&dead_api, &dup_kv_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("Duplicate KV namespace title")
            ));

            // 7. extra_secrets overlapping minted PQ key rejected on fresh room deploy.
            let mut web_ov = base_worker(RoomWorkerRole::Web, "room-web", &empty_b);
            web_ov.extra_secrets.push((
                String::from(SECRET_PQ_SIGNING_SEED_V2),
                Zeroizing::new(String::from("override")),
            ));
            let ov_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: web_ov,
                mcp: base_worker(RoomWorkerRole::Mcp, "room-mcp", &empty_b),
                backup: None,
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            let (base_ov, _, h_ov) = mock_server(vec![
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
            ])
            .await;
            let ov_api = fast_api(&http, &base_ov);
            assert!(matches!(
                preflight_room_deploy(&ov_api, &ov_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("PQ_SIGNING_SEED_V2")
            ));
            h_ov.await.unwrap();

            // 8. Existing signing seed with empty web generated_secrets and missing mcp verify key
            // fails closed without rotation, and rejects verify-only minting when rotating.
            let mut web_keep = base_worker(RoomWorkerRole::Web, "room-web", &empty_b);
            web_keep.generated_secrets = Some(Vec::new());
            let mut mcp_verify_only = base_worker(RoomWorkerRole::Mcp, "room-mcp", &empty_b);
            mcp_verify_only.generated_secrets = Some(vec![RoomSecretKind::PqVerifyKeysV2]);
            let mut mismatch_plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: web_keep,
                mcp: mcp_verify_only,
                backup: None,
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };
            let (base_mm1, _, h_mm1) = mock_server(vec![
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"bindings":[{"type":"secret_text","name":"PQ_SIGNING_SEED_V2"}]}}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
            ])
            .await;
            let mm1_api = fast_api(&http, &base_mm1);
            assert!(matches!(
                preflight_room_deploy(&mm1_api, &mismatch_plan).await,
                Err(DeployError::Local(ref m)) if m.contains("partial PQ secrets")
            ));
            h_mm1.await.unwrap();

            mismatch_plan.rotate_pq_secrets = true;
            let (base_mm2, _, h_mm2) = mock_server(vec![
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"bindings":[{"type":"secret_text","name":"PQ_SIGNING_SEED_V2"}]}}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":{"bindings":[]}}"#),
            ])
            .await;
            let mm2_api = fast_api(&http, &base_mm2);
            assert!(matches!(
                preflight_room_deploy(&mm2_api, &mismatch_plan).await,
                Err(DeployError::Local(ref m))
                    if m.contains("Cannot mint PQ_VERIFY_KEYS_V2 without also pushing matching PQ_SIGNING_SEED_V2")
            ));
            h_mm2.await.unwrap();
        });
    }

    #[test]
    fn execute_room_deploy_approved_aborts_stale_first_time_approval_without_mutating() {
        run(async {
            let web_bundle = test_bundle("web", Vec::new(), json!({}));
            let mcp_bundle = test_bundle("mcp", Vec::new(), json!({}));
            let preflight_replies = vec![
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
            ];
            let (base_pre, _, h_pre) = mock_server(preflight_replies).await;
            let http = reqwest::Client::new();
            let pre_api = fast_api(&http, &base_pre);

            let plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: RoomWorkerPlan {
                    role: RoomWorkerRole::Web,
                    script_name: String::from("room-web"),
                    bundle: &web_bundle,
                    bind_d1: false,
                    kv_binding_names: Vec::new(),
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: None,
                    enable_workers_dev: false,
                    health_path: None,
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                },
                mcp: RoomWorkerPlan {
                    role: RoomWorkerRole::Mcp,
                    script_name: String::from("room-mcp"),
                    bundle: &mcp_bundle,
                    bind_d1: false,
                    kv_binding_names: Vec::new(),
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: None,
                    enable_workers_dev: false,
                    health_path: None,
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                },
                backup: None,
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };

            let prepared = preflight_room_deploy(&pre_api, &plan).await.unwrap();
            assert!(prepared.will_mint_pq_secrets());
            h_pre.await.unwrap();

            // Simulate another setup writing PQ_SIGNING_SEED_V2 after preflight/approval.
            let exec_replies = vec![MockReply::json(
                "200 OK",
                r#"{"success":true,"result":{"bindings":[{"type":"secret_text","name":"PQ_SIGNING_SEED_V2"}]}}"#,
            )];
            let (base_exec, seen_exec, h_exec) = mock_server(exec_replies).await;
            let exec_api = fast_api(&http, &base_exec);
            let err = execute_room_deploy_approved(&exec_api, prepared).await.unwrap_err();
            assert!(
                matches!(err, DeployError::Refused(ref m) if m.contains("stale first-time setup"))
            );
            h_exec.await.unwrap();
            assert!(seen_exec.lock().unwrap().iter().all(|r| r.method == "GET"));
        });
    }

    #[test]
    fn deploy_room_with_approval_denies_wrong_digest_without_mutating() {
        run(async {
            let web_bundle = test_bundle("web", Vec::new(), json!({}));
            let mcp_bundle = test_bundle("mcp", Vec::new(), json!({}));
            let replies = vec![
                // preflight script_exists x2
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                // check_free_plan_limits_multi: list_scripts + list_d1
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            let gate = ApprovalGate::new();

            let plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: None,
                kv_namespaces: Vec::new(),
                r2_buckets: Vec::new(),
                web: RoomWorkerPlan {
                    role: RoomWorkerRole::Web,
                    script_name: String::from("room-web"),
                    bundle: &web_bundle,
                    bind_d1: false,
                    kv_binding_names: Vec::new(),
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: None,
                    enable_workers_dev: false,
                    health_path: None,
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                },
                mcp: RoomWorkerPlan {
                    role: RoomWorkerRole::Mcp,
                    script_name: String::from("room-mcp"),
                    bundle: &mcp_bundle,
                    bind_d1: false,
                    kv_binding_names: Vec::new(),
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: None,
                    enable_workers_dev: false,
                    health_path: None,
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                },
                backup: None,
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: None,
                kem_kid: None,
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };

            let err = deploy_room_with_approval(&api, &gate, &plan, |label, _digest| {
                let wrong = "0".repeat(64);
                assert!(!gate.answer_with_digest(&label, true, &wrong));
                gate.cancel(&label);
                async {}
            })
            .await
            .unwrap_err();
            assert!(matches!(err, DeployError::Refused(_)));
            handle.await.unwrap();
            assert!(seen.lock().unwrap().iter().all(|r| r.method == "GET"));
        });
    }

    #[test]
    fn deploy_room_with_approval_orchestrates_three_workers_least_privilege_secrets_and_attachments()
     {
        run(async {
            let mig_sql = "CREATE TABLE IF NOT EXISTS room_items (id INT);";
            let shared_mig = MigrationFile {
                name: String::from("0001_room.sql"),
                sql: mig_sql.to_owned(),
                sha256: sha256_hex(mig_sql.as_bytes()),
            };
            let web_bundle = test_bundle("web", vec![shared_mig.clone()], json!({}));
            let mcp_bundle = test_bundle(
                "mcp",
                vec![shared_mig],
                json!({ "kv_namespaces": [{ "binding": "OAUTH_KV", "id": "REPLACE_ME" }] }),
            );
            let backup_bundle = test_bundle("backup", Vec::new(), json!({}));

            let replies = vec![
                // --- Preflight ---
                // web zone lookup (room.example.org miss -> example.org hit) + script_exists
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":[{{"id":"{ZONE_ID}","name":"example.org"}}]}}"#
                    ),
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                // mcp script_exists (zone explicit)
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                // backup script_exists
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                // find_d1 (name + full list fallback)
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                // find_kv_namespace
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[],"result_info":{"page":1,"total_pages":1}}"#,
                ),
                // check_free_plan_limits_multi: scripts + d1
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                // --- Execute ---
                // Revalidate secret inventory for first-time PQ minting (web, mcp, backup)
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                MockReply::json(
                    "404 Not Found",
                    r#"{"success":false,"errors":[{"code":10007,"message":"missing"}]}"#,
                ),
                // ensure_d1_database: find (2) + create
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":{{"uuid":"{D1_UUID}","name":"room_db"}}}}"#
                    ),
                ),
                // ensure_kv_namespace: find + create
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[],"result_info":{"page":1,"total_pages":1}}"#,
                ),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":{{"id":"{KV_ID}","title":"room-oauth"}}}}"#
                    ),
                ),
                // ensure_r2_bucket: find 404 + create
                MockReply::json("404 Not Found", r#"{"success":false,"errors":[]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"name":"room-files"}}"#),
                // apply_d1_migrations: CREATE ledger, SELECT applied, batch 0001_room.sql
                MockReply::json("200 OK", r#"{"success":true,"result":[{"results":[]}]}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[{"results":[]}]}"#),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":[{"success":true},{"success":true}]}"#,
                ),
                // web: upload, 4 secrets, attach_custom_domain
                MockReply::json("200 OK", r#"{"success":true,"result":{"id":"room-web"}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json(
                    "200 OK",
                    format!(
                        r#"{{"success":true,"result":{{"id":"dom-1","zone_id":"{ZONE_ID}","zone_name":"example.org","hostname":"room.example.org","service":"room-web","environment":"production"}}}}"#
                    ),
                ),
                // mcp: upload, 1 secret (PQ_VERIFY_KEYS_V2), list_routes + create route
                MockReply::json("200 OK", r#"{"success":true,"result":{"id":"room-mcp"}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":null}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":[]}"#),
                MockReply::json(
                    "200 OK",
                    r#"{"success":true,"result":{"id":"rt-1","pattern":"mcp.example.org/*","script":"room-mcp"}}"#,
                ),
                // backup: upload, subdomain lookup, enable_subdomain
                MockReply::json("200 OK", r#"{"success":true,"result":{"id":"room-backup"}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"subdomain":"demo-sub"}}"#),
                MockReply::json("200 OK", r#"{"success":true,"result":{"enabled":true}}"#),
            ];
            let (base, seen, handle) = mock_server(replies).await;
            let http = reqwest::Client::new();
            let api = fast_api(&http, &base);
            let gate = ApprovalGate::new();

            let plan = RoomDeployPlan {
                account_id: ACCOUNT.to_owned(),
                d1_name: Some(String::from("room_db")),
                kv_namespaces: vec![RoomKvSpec {
                    binding: String::from("OAUTH_KV"),
                    title: String::from("room-oauth"),
                }],
                r2_buckets: vec![String::from("room-files")],
                web: RoomWorkerPlan {
                    role: RoomWorkerRole::Web,
                    script_name: String::from("room-web"),
                    bundle: &web_bundle,
                    bind_d1: true,
                    kv_binding_names: Vec::new(),
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: Some(WorkerAttachment::CustomDomain {
                        hostname: String::from("room.example.org"),
                        zone_id: None,
                        environment: None,
                    }),
                    enable_workers_dev: false,
                    health_path: Some(String::from("/api/health")),
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                },
                mcp: RoomWorkerPlan {
                    role: RoomWorkerRole::Mcp,
                    script_name: String::from("room-mcp"),
                    bundle: &mcp_bundle,
                    bind_d1: true,
                    kv_binding_names: vec![String::from("OAUTH_KV")],
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: Some(WorkerAttachment::Route {
                        pattern: String::from("mcp.example.org/*"),
                        zone_id: Some(ZONE_ID.to_owned()),
                    }),
                    enable_workers_dev: false,
                    health_path: Some(String::from("/health")),
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                },
                backup: Some(RoomWorkerPlan {
                    role: RoomWorkerRole::Backup,
                    script_name: String::from("room-backup"),
                    bundle: &backup_bundle,
                    bind_d1: false,
                    kv_binding_names: Vec::new(),
                    workers_ai_binding: None,
                    artifacts_bindings: Vec::new(),
                    attachment: None,
                    enable_workers_dev: true,
                    health_path: None,
                    skip_health_check: true,
                    extra_secrets: Vec::new(),
                    generated_secrets: None,
                    adding_crons: 0,
                }),
                mint_pq_secrets: true,
                rotate_pq_secrets: false,
                signing_kid: Some(String::from("dsa-test")),
                kem_kid: Some(String::from("kem-test")),
                health_tries: 1,
                health_gap: Duration::from_millis(1),
            };

            let exec = deploy_room_with_approval(&api, &gate, &plan, |label, digest| {
                let view = gate.view(&label).unwrap();
                assert!(view.payload.contains("PQ_SIGNING_SEED_V2"));
                assert!(view.payload.contains("room-oauth"));
                assert!(gate.answer_with_digest(&label, true, &digest));
                async {}
            })
            .await
            .unwrap();

            handle.await.unwrap();

            // Verify outcomes and least-privilege secret assignment.
            assert_eq!(exec.outcome.d1_id.as_deref(), Some(D1_UUID));
            assert_eq!(exec.outcome.kv_namespaces[0].id, KV_ID);
            assert_eq!(exec.outcome.r2_buckets, vec!["room-files"]);
            assert_eq!(exec.outcome.web.worker_url.as_deref(), Some("https://room.example.org"));
            assert_eq!(
                exec.outcome.web.applied_secrets,
                vec![
                    "PQ_SIGNING_SEED_V2",
                    "PQ_KEM_PRIVATE_SEED_V1",
                    "PASSWORD_PEPPER",
                    "PQ_VERIFY_KEYS_V2"
                ]
            );
            assert_eq!(exec.outcome.mcp.worker_url.as_deref(), Some("https://mcp.example.org"));
            assert_eq!(exec.outcome.mcp.applied_secrets, vec!["PQ_VERIFY_KEYS_V2"]);
            let backup_out = exec.outcome.backup.as_ref().unwrap();
            assert_eq!(
                backup_out.worker_url.as_deref(),
                Some("https://room-backup.demo-sub.workers.dev")
            );
            assert!(backup_out.applied_secrets.is_empty());

            // Verify outcome JSON never contains minted secret values.
            let out_json = serde_json::to_string(&exec.outcome).unwrap();
            let minted = exec.minted_secrets().unwrap();
            for (_name, secret) in
                minted.secrets_for_kinds(&RoomWorkerRole::Web.default_generated_secrets())
            {
                assert!(!out_json.contains(secret));
            }
            assert!(!format!("{exec:?}").contains(minted.signing_seed_v2.as_str()));

            // Verify MCP upload multipart contained resolved KV_ID and D1 migration ran exactly once.
            let reqs = seen.lock().unwrap();
            let mig_batches: Vec<&Seen> = reqs
                .iter()
                .filter(|r| r.target.ends_with("/query") && r.body.contains("\"batch\""))
                .collect();
            assert_eq!(mig_batches.len(), 1);
            let mcp_upload = reqs
                .iter()
                .find(|r| r.method == "PUT" && r.target.ends_with("/workers/scripts/room-mcp"))
                .unwrap();
            assert!(mcp_upload.body.contains(KV_ID));
        });
    }
}
