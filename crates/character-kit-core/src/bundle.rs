//! Worker bundle parsing, SHA-256 verification, canonical JSON hashing, D1 plans, and multipart forms.
//!
//! Pure Rust with zero Tauri or filesystem dependencies. Rejects traversal names, oversized bundles,
//! missing main modules, invalid hashes, and multipart boundary collisions before deploy.

use std::{
    collections::{BTreeMap, HashSet},
    fmt,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::cloudflare::D1Migration;

/// Maximum modules allowed in a single Worker bundle.
pub const MAX_MODULES: usize = 64;
/// Maximum SQL migrations allowed in a single Worker bundle.
pub const MAX_MIGRATIONS: usize = 256;
/// Maximum decoded byte length allowed for any single Worker module (5 MiB).
pub const MAX_MODULE_BYTES: usize = 5 * 1024 * 1024;
/// Maximum total decoded module plus migration SQL bytes in one bundle (10 MiB).
pub const MAX_BUNDLE_BYTES: usize = 10 * 1024 * 1024;

/// Why a bundle failed parsing, integrity verification, or multipart encoding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum BundleError {
    InvalidJson(String),
    InvalidName(String),
    DuplicateName(String),
    InvalidBase64(String),
    HashMismatch(String),
    SizeLimit(String),
    MissingMainModule,
    InvalidMetadata(String),
    BoundaryCollision,
    RandomFailed(String),
}

impl fmt::Display for BundleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidJson(msg)
            | Self::InvalidName(msg)
            | Self::DuplicateName(msg)
            | Self::InvalidBase64(msg)
            | Self::HashMismatch(msg)
            | Self::SizeLimit(msg)
            | Self::InvalidMetadata(msg)
            | Self::RandomFailed(msg) => f.write_str(msg),
            Self::MissingMainModule => f.write_str("Bundle main_module does not exist in modules"),
            Self::BoundaryCollision => {
                f.write_str("Multipart boundary collides with serialized bundle content")
            }
        }
    }
}

impl std::error::Error for BundleError {}

/// One encoded ES/text/binary module inside a Worker [`Bundle`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Module {
    pub name: String,
    pub content_type: String,
    pub content_base64: String,
    pub sha256: String,
}

/// One integrity-checked SQL migration bundled with a Worker deploy artifact.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationFile {
    pub name: String,
    pub sql: String,
    pub sha256: String,
}

/// Verified Worker deployment bundle containing modules, metadata, optional migrations, and manifest hash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bundle {
    pub main_module: String,
    pub modules: Vec<Module>,
    #[serde(default)]
    pub metadata: Value,
    #[serde(default)]
    pub migrations: Vec<MigrationFile>,
    pub manifest_sha256: String,
}

/// Returns the lowercase 64-char SHA-256 hex digest of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Compares two strings in time dependent only on equal length, folding ASCII case to lowercase.
pub fn constant_time_eq(left: &str, right: &str) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.bytes().zip(right.bytes()) {
        diff |= a.to_ascii_lowercase() ^ b.to_ascii_lowercase();
    }
    diff == 0
}

fn canonicalize_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.clone(), canonicalize_value(v));
            }
            let mut out = Map::with_capacity(sorted.len());
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonicalize_value).collect()),
        other => other.clone(),
    }
}

/// Serializes `value` deterministically with recursively sorted object keys and no whitespace.
pub fn canonical_json(value: &Value) -> String {
    let sorted = canonicalize_value(value);
    serde_json::to_string(&sorted).unwrap_or_default()
}

/// Returns the lowercase SHA-256 hex digest of `canonical_json(value)`.
pub fn canonical_sha256(value: &Value) -> String {
    sha256_hex(canonical_json(value).as_bytes())
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate_entry_name(name: &str, kind: &str) -> Result<(), BundleError> {
    if name.is_empty()
        || name.len() > 128
        || name.starts_with('.')
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.chars().any(|c| c == '\0' || c.is_control() || c == '"')
    {
        return Err(BundleError::InvalidName(format!("Unsafe {kind} name: {name}")));
    }
    Ok(())
}

fn validate_content_type(ct: &str) -> Result<(), BundleError> {
    let clean = ct.trim();
    if clean.is_empty()
        || !clean.contains('/')
        || clean.chars().any(|c| c.is_control() || c == '\r' || c == '\n')
    {
        return Err(BundleError::InvalidName(String::from("Invalid module Content-Type")));
    }
    Ok(())
}

/// One validated Cloudflare Artifacts binding mapped into Worker upload metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactsBinding {
    #[serde(alias = "binding")]
    pub name: String,
    pub namespace: String,
}

/// One validated Cloudflare KV namespace binding mapped into Worker upload metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KvBinding {
    #[serde(alias = "binding")]
    pub name: String,
    pub namespace_id: String,
}

/// Optional binding overrides applied when serializing Worker upload metadata and multipart forms.
#[derive(Debug, Clone, Default)]
pub struct UploadBindings<'a> {
    pub database_id: Option<&'a str>,
    pub ai_binding: Option<&'a str>,
    pub artifacts_bindings: &'a [ArtifactsBinding],
    pub kv_bindings: &'a [KvBinding],
}

/// Validates a KV namespace binding name and 32-hex-digit namespace ID fail-closed.
pub fn validate_kv_binding(name: &str, namespace_id: &str) -> Result<KvBinding, BundleError> {
    let clean_name = validate_worker_binding_name(name)?;
    let clean_id = crate::cloudflare::validate_kv_namespace_id(namespace_id)
        .map_err(|e| BundleError::InvalidMetadata(e.to_string()))?;
    Ok(KvBinding { name: clean_name.to_owned(), namespace_id: clean_id.to_owned() })
}

fn push_unique_kv_binding(out: &mut Vec<KvBinding>, entry: KvBinding) -> Result<(), BundleError> {
    if let Some(existing) = out.iter().find(|b| b.name == entry.name) {
        if existing.namespace_id != entry.namespace_id {
            return Err(BundleError::InvalidMetadata(format!(
                "Conflicting KV binding namespace IDs for {}: {} and {}",
                entry.name, existing.namespace_id, entry.namespace_id
            )));
        }
        return Ok(());
    }
    out.push(entry);
    Ok(())
}

/// Validates an Artifacts binding name and namespace identifier fail-closed.
pub fn validate_artifacts_binding(
    name: &str,
    namespace: &str,
) -> Result<ArtifactsBinding, BundleError> {
    let clean_name = validate_worker_binding_name(name)?;
    let clean_ns = crate::artifacts::validate_namespace_name(namespace)
        .map_err(|e| BundleError::InvalidMetadata(e.to_string()))?;
    Ok(ArtifactsBinding { name: clean_name.to_owned(), namespace: clean_ns.to_owned() })
}

fn push_unique_artifacts_binding(
    out: &mut Vec<ArtifactsBinding>,
    entry: ArtifactsBinding,
) -> Result<(), BundleError> {
    if let Some(existing) = out.iter().find(|b| b.name == entry.name) {
        if existing.namespace != entry.namespace {
            return Err(BundleError::InvalidMetadata(format!(
                "Conflicting Artifacts binding namespaces for {}: {} and {}",
                entry.name, existing.namespace, entry.namespace
            )));
        }
        return Ok(());
    }
    out.push(entry);
    Ok(())
}

/// Validates a Worker binding identifier (`1..=64`, `[A-Za-z_][A-Za-z0-9_]*`).
pub fn validate_worker_binding_name(name: &str) -> Result<&str, BundleError> {
    let trimmed = name.trim();
    let bytes = trimmed.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 64
        || !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        || !bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'_')
    {
        return Err(BundleError::InvalidMetadata(String::from("Invalid Worker binding name")));
    }
    Ok(trimmed)
}

fn take_bindings_array(obj: &Map<String, Value>) -> Result<Vec<Value>, BundleError> {
    match obj.get("bindings") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => Ok(items.clone()),
        Some(_) => {
            Err(BundleError::InvalidMetadata(String::from("metadata.bindings must be an array")))
        }
    }
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

impl Bundle {
    /// Parses a JSON bundle string and validates all limits, names, hashes, and manifest digest.
    pub fn from_json(raw: &str) -> Result<Self, BundleError> {
        if raw.len() > MAX_BUNDLE_BYTES * 2 {
            return Err(BundleError::SizeLimit(String::from("Serialized bundle exceeds limit")));
        }
        let bundle: Self =
            serde_json::from_str(raw).map_err(|e| BundleError::InvalidJson(e.to_string()))?;
        bundle.verify()?;
        Ok(bundle)
    }

    /// Computes the deterministic expected `manifest_sha256` digest from bundle fields.
    pub fn expected_manifest_sha256(&self) -> String {
        let manifest = json!({
            "main_module": self.main_module,
            "metadata": self.metadata,
            "migrations": self
                .migrations
                .iter()
                .map(|m| {
                    json!({
                        "name": m.name,
                        "sha256": m.sha256.to_ascii_lowercase(),
                    })
                })
                .collect::<Vec<_>>(),
            "modules": self
                .modules
                .iter()
                .map(|m| {
                    json!({
                        "content_type": m.content_type,
                        "name": m.name,
                        "sha256": m.sha256.to_ascii_lowercase(),
                    })
                })
                .collect::<Vec<_>>(),
        });
        canonical_sha256(&manifest)
    }

    fn decode_and_verify(&self) -> Result<Vec<(&Module, Vec<u8>)>, BundleError> {
        validate_entry_name(&self.main_module, "main_module")?;
        if self.modules.is_empty() || self.modules.len() > MAX_MODULES {
            return Err(BundleError::SizeLimit(format!(
                "Bundle must contain 1 to {MAX_MODULES} modules"
            )));
        }
        if self.migrations.len() > MAX_MIGRATIONS {
            return Err(BundleError::SizeLimit(format!(
                "Bundle exceeds maximum {MAX_MIGRATIONS} migrations"
            )));
        }
        if !self.metadata.is_null() && !self.metadata.is_object() {
            return Err(BundleError::InvalidMetadata(String::from(
                "Bundle metadata must be a JSON object or null",
            )));
        }

        let mut total_bytes = 0usize;
        let mut seen_modules = HashSet::with_capacity(self.modules.len());
        let mut decoded = Vec::with_capacity(self.modules.len());
        let mut has_main = false;

        for module in &self.modules {
            validate_entry_name(&module.name, "module")?;
            validate_content_type(&module.content_type)?;
            if !seen_modules.insert(module.name.as_str()) {
                return Err(BundleError::DuplicateName(format!(
                    "Duplicate module name: {}",
                    module.name
                )));
            }
            if !is_sha256_hex(&module.sha256) {
                return Err(BundleError::HashMismatch(format!(
                    "Malformed SHA-256 hex for module {}",
                    module.name
                )));
            }
            if module.name == self.main_module {
                has_main = true;
            }
            let raw = STANDARD.decode(module.content_base64.trim()).map_err(|_| {
                BundleError::InvalidBase64(format!("Invalid base64 in module {}", module.name))
            })?;
            if raw.len() > MAX_MODULE_BYTES {
                return Err(BundleError::SizeLimit(format!(
                    "Module {} exceeds {MAX_MODULE_BYTES} bytes",
                    module.name
                )));
            }
            total_bytes =
                total_bytes.checked_add(raw.len()).filter(|n| *n <= MAX_BUNDLE_BYTES).ok_or_else(
                    || BundleError::SizeLimit(format!("Bundle exceeds {MAX_BUNDLE_BYTES} bytes")),
                )?;
            let actual = sha256_hex(&raw);
            if !constant_time_eq(&actual, &module.sha256) {
                return Err(BundleError::HashMismatch(format!(
                    "SHA-256 mismatch for module {}",
                    module.name
                )));
            }
            decoded.push((module, raw));
        }

        if !has_main {
            return Err(BundleError::MissingMainModule);
        }

        let mut seen_migrations = HashSet::with_capacity(self.migrations.len());
        for mig in &self.migrations {
            validate_entry_name(&mig.name, "migration")?;
            if !seen_migrations.insert(mig.name.as_str()) {
                return Err(BundleError::DuplicateName(format!(
                    "Duplicate migration name: {}",
                    mig.name
                )));
            }
            if mig.sql.trim().is_empty() {
                return Err(BundleError::InvalidJson(format!(
                    "Migration {} SQL cannot be empty",
                    mig.name
                )));
            }
            if !is_sha256_hex(&mig.sha256) {
                return Err(BundleError::HashMismatch(format!(
                    "Malformed SHA-256 hex for migration {}",
                    mig.name
                )));
            }
            total_bytes = total_bytes
                .checked_add(mig.sql.len())
                .filter(|n| *n <= MAX_BUNDLE_BYTES)
                .ok_or_else(|| {
                    BundleError::SizeLimit(format!("Bundle exceeds {MAX_BUNDLE_BYTES} bytes"))
                })?;
            let actual = sha256_hex(mig.sql.as_bytes());
            if !constant_time_eq(&actual, &mig.sha256) {
                return Err(BundleError::HashMismatch(format!(
                    "SHA-256 mismatch for migration {}",
                    mig.name
                )));
            }
        }

        if !is_sha256_hex(&self.manifest_sha256) {
            return Err(BundleError::HashMismatch(String::from("Malformed manifest_sha256")));
        }
        let expected_manifest = self.expected_manifest_sha256();
        if !constant_time_eq(&expected_manifest, &self.manifest_sha256) {
            return Err(BundleError::HashMismatch(String::from(
                "Bundle manifest_sha256 does not match bundle contents",
            )));
        }

        Ok(decoded)
    }

    /// Validates names, duplicates, limits, base64, SHA-256 hashes, and `manifest_sha256`.
    pub fn verify(&self) -> Result<(), BundleError> {
        let _ = self.decode_and_verify()?;
        Ok(())
    }

    /// Returns ordered [`D1Migration`] steps sorted by migration filename.
    pub fn migration_plan(&self) -> Vec<D1Migration> {
        let mut plan: Vec<D1Migration> = self
            .migrations
            .iter()
            .map(|m| D1Migration { name: m.name.clone(), sql: m.sql.clone() })
            .collect();
        plan.sort_by(|a, b| a.name.cmp(&b.name));
        plan
    }

    /// Resolves the D1 binding variable name declared in bundle metadata, defaulting to `"DB"`.
    pub fn d1_binding_name(&self) -> String {
        if let Some(name) = self
            .metadata
            .get("bindings")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("d1"))
            })
            .and_then(|b| b.get("name"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            return name.to_owned();
        }
        self.metadata
            .get("d1_databases")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|d| d.get("binding").or_else(|| d.get("name")))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("DB")
            .to_owned()
    }

    /// Resolves the Workers AI binding variable name declared in bundle metadata, if any.
    /// Returns `None` if `metadata.bindings` contains any invalid or conflicting `type == "ai"` entries.
    pub fn ai_binding_name(&self) -> Option<String> {
        if let Some(arr) = self.metadata.get("bindings").and_then(Value::as_array) {
            let mut found: Option<String> = None;
            let mut saw_ai = false;
            for entry in arr {
                if entry.get("type").and_then(Value::as_str) == Some("ai") {
                    saw_ai = true;
                    let Ok(clean) = entry
                        .get("name")
                        .and_then(Value::as_str)
                        .ok_or(())
                        .and_then(|s| validate_worker_binding_name(s).map_err(|_| ()))
                    else {
                        return None;
                    };
                    if let Some(prev) = &found {
                        if prev != clean {
                            return None;
                        }
                    } else {
                        found = Some(clean.to_owned());
                    }
                }
            }
            if saw_ai {
                return found;
            }
        }
        self.metadata
            .get("ai")
            .and_then(|ai| ai.get("binding"))
            .and_then(Value::as_str)
            .and_then(|s| validate_worker_binding_name(s).ok())
            .map(str::to_owned)
    }

    /// Resolves and validates Artifacts bindings declared in `metadata.bindings` (`type == "artifacts"`)
    /// and Wrangler-style `metadata.artifacts` entries, rejecting invalid names, invalid namespaces,
    /// and conflicting namespaces for the same binding name.
    pub fn artifacts_bindings(&self) -> Result<Vec<ArtifactsBinding>, BundleError> {
        let mut out: Vec<ArtifactsBinding> = Vec::new();
        if let Some(bindings) = self.metadata.get("bindings") {
            let Some(arr) = bindings.as_array() else {
                return Err(BundleError::InvalidMetadata(String::from(
                    "metadata.bindings must be an array",
                )));
            };
            for item in arr {
                if item.get("type").and_then(Value::as_str) == Some("artifacts") {
                    let raw_name = item.get("name").and_then(Value::as_str).ok_or_else(|| {
                        BundleError::InvalidMetadata(String::from(
                            "Artifacts binding entry must include a name string",
                        ))
                    })?;
                    let raw_ns =
                        item.get("namespace").and_then(Value::as_str).ok_or_else(|| {
                            BundleError::InvalidMetadata(String::from(
                                "Artifacts binding entry must include a namespace string",
                            ))
                        })?;
                    let valid = validate_artifacts_binding(raw_name, raw_ns)?;
                    push_unique_artifacts_binding(&mut out, valid)?;
                }
            }
        }
        if let Some(wrangler_artifacts) = self.metadata.get("artifacts")
            && !wrangler_artifacts.is_null()
        {
            let Some(arr) = wrangler_artifacts.as_array() else {
                return Err(BundleError::InvalidMetadata(String::from(
                    "metadata.artifacts must be an array",
                )));
            };
            for item in arr {
                let raw_name = item
                    .get("binding")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        BundleError::InvalidMetadata(String::from(
                            "metadata.artifacts entry must include a binding string",
                        ))
                    })?;
                let raw_ns = item.get("namespace").and_then(Value::as_str).ok_or_else(|| {
                    BundleError::InvalidMetadata(String::from(
                        "metadata.artifacts entry must include a namespace string",
                    ))
                })?;
                let valid = validate_artifacts_binding(raw_name, raw_ns)?;
                push_unique_artifacts_binding(&mut out, valid)?;
            }
        }
        Ok(out)
    }

    /// Builds Worker upload metadata JSON, preserving existing fields, `secret_text` retention,
    /// and optionally binding D1, Workers AI, Artifacts, and KV namespace bindings without mutating
    /// `self.metadata`.
    pub fn upload_metadata_with(
        &self,
        bindings_in: &UploadBindings<'_>,
    ) -> Result<Vec<u8>, BundleError> {
        let database_id = bindings_in.database_id;
        let ai_binding = bindings_in.ai_binding;
        let artifacts_bindings = bindings_in.artifacts_bindings;
        let kv_bindings = bindings_in.kv_bindings;

        let mut obj = match &self.metadata {
            Value::Null => Map::new(),
            Value::Object(map) => map.clone(),
            _ => {
                return Err(BundleError::InvalidMetadata(String::from(
                    "Bundle metadata must be a JSON object or null",
                )));
            }
        };
        obj.insert(String::from("main_module"), Value::String(self.main_module.clone()));

        let mut keep = match obj.get("keep_bindings") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(items)) => items.clone(),
            Some(_) => {
                return Err(BundleError::InvalidMetadata(String::from(
                    "metadata.keep_bindings must be an array",
                )));
            }
        };
        if !keep.iter().any(|v| v.as_str() == Some("secret_text")) {
            keep.push(Value::String(String::from("secret_text")));
        }
        obj.insert(String::from("keep_bindings"), Value::Array(keep));

        let explicit_ai =
            ai_binding.map(validate_worker_binding_name).transpose()?.map(str::to_owned);
        let wrangler_ai = match obj.get("ai") {
            None | Some(Value::Null) => None,
            Some(Value::Object(map)) => {
                let raw = map.get("binding").and_then(Value::as_str).ok_or_else(|| {
                    BundleError::InvalidMetadata(String::from(
                        "metadata.ai must be an object with a binding string",
                    ))
                })?;
                Some(validate_worker_binding_name(raw)?.to_owned())
            }
            Some(_) => {
                return Err(BundleError::InvalidMetadata(String::from(
                    "metadata.ai must be an object with a binding string",
                )));
            }
        };

        let existing_bindings = take_bindings_array(&obj)?;
        let mut bindings_ai: Option<String> = None;
        for item in &existing_bindings {
            if item.get("type").and_then(Value::as_str) == Some("ai") {
                let raw_name = item.get("name").and_then(Value::as_str).ok_or_else(|| {
                    BundleError::InvalidMetadata(String::from(
                        "Workers AI binding entry must include a name string",
                    ))
                })?;
                let clean_name = validate_worker_binding_name(raw_name)?;
                if let Some(prev) = &bindings_ai {
                    if prev != clean_name && explicit_ai.is_none() {
                        return Err(BundleError::InvalidMetadata(format!(
                            "Conflicting Workers AI bindings in metadata.bindings: {prev} and {clean_name}"
                        )));
                    }
                } else {
                    bindings_ai = Some(clean_name.to_owned());
                }
            }
        }
        let resolved_ai = explicit_ai.or(bindings_ai).or(wrangler_ai);

        let mut resolved_artifacts = self.artifacts_bindings()?;
        for extra in artifacts_bindings {
            let valid = validate_artifacts_binding(&extra.name, &extra.namespace)?;
            push_unique_artifacts_binding(&mut resolved_artifacts, valid)?;
        }

        let mut requested_kv: Vec<KvBinding> = Vec::new();
        for kv in kv_bindings {
            let valid = validate_kv_binding(&kv.name, &kv.namespace_id)?;
            push_unique_kv_binding(&mut requested_kv, valid)?;
        }
        let has_wrangler_kv = matches!(obj.get("kv_namespaces"), Some(Value::Array(_)));
        let mut wrangler_kv: Vec<KvBinding> = Vec::new();
        if let Some(raw_kv) = obj.get("kv_namespaces")
            && !raw_kv.is_null()
        {
            let Some(arr) = raw_kv.as_array() else {
                return Err(BundleError::InvalidMetadata(String::from(
                    "metadata.kv_namespaces must be an array",
                )));
            };
            for item in arr {
                let raw_name = item
                    .get("binding")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        BundleError::InvalidMetadata(String::from(
                            "metadata.kv_namespaces entry must include a binding string",
                        ))
                    })?;
                let clean_name = validate_worker_binding_name(raw_name)?;
                let override_id = requested_kv
                    .iter()
                    .find(|k| k.name == clean_name)
                    .map(|k| k.namespace_id.as_str());
                let raw_id =
                    item.get("id").or_else(|| item.get("namespace_id")).and_then(Value::as_str);
                let resolved_id = match raw_id {
                    Some(id) if crate::cloudflare::validate_kv_namespace_id(id).is_ok() => {
                        override_id.unwrap_or(id.trim())
                    }
                    _ => override_id.ok_or_else(|| {
                        BundleError::InvalidMetadata(format!(
                            "metadata.kv_namespaces entry {clean_name} is missing a valid namespace ID"
                        ))
                    })?,
                };
                let valid = validate_kv_binding(clean_name, resolved_id)?;
                push_unique_kv_binding(&mut wrangler_kv, valid)?;
            }
        }
        for kv in &requested_kv {
            if let Some(existing) = wrangler_kv.iter_mut().find(|w| w.name == kv.name) {
                existing.namespace_id = kv.namespace_id.clone();
            } else {
                wrangler_kv.push(kv.clone());
            }
        }

        if let Some(raw_id) = database_id {
            let clean_id = crate::cloudflare::validate_d1_database_id(raw_id)
                .map_err(|e| BundleError::InvalidMetadata(e.to_string()))?;
            let has_valid_uuid = |val: Option<&Value>| {
                val.and_then(Value::as_str)
                    .is_some_and(|s| crate::cloudflare::validate_d1_database_id(s).is_ok())
            };
            let mut bindings = take_bindings_array(&obj)?;
            let mut saw_d1_binding = false;
            for item in &mut bindings {
                if item.get("type").and_then(Value::as_str) == Some("d1")
                    && let Some(entry) = item.as_object_mut()
                {
                    saw_d1_binding = true;
                    if !has_valid_uuid(entry.get("id")) {
                        entry.insert(String::from("id"), Value::String(clean_id.to_owned()));
                    }
                }
            }
            if !saw_d1_binding {
                bindings.push(json!({
                    "type": "d1",
                    "name": self.d1_binding_name(),
                    "id": clean_id,
                }));
            }
            obj.insert(String::from("bindings"), Value::Array(bindings));
            if let Some(Value::Array(dbs)) = obj.get_mut("d1_databases") {
                for db in dbs {
                    if let Some(entry) = db.as_object_mut()
                        && !has_valid_uuid(entry.get("database_id").or_else(|| entry.get("id")))
                    {
                        entry.insert(
                            String::from("database_id"),
                            Value::String(clean_id.to_owned()),
                        );
                    }
                }
            }
        }

        if let Some(clean_ai) = resolved_ai {
            obj.remove("ai");
            let mut bindings = take_bindings_array(&obj)?;
            bindings.retain(|b| b.get("type").and_then(Value::as_str) != Some("ai"));
            if bindings.iter().any(|b| {
                b.get("name").and_then(Value::as_str).is_some_and(|n| n.trim() == clean_ai)
            }) {
                return Err(BundleError::InvalidMetadata(format!(
                    "Workers AI binding name {clean_ai} collides with an existing binding"
                )));
            }
            bindings.push(json!({
                "type": "ai",
                "name": clean_ai,
            }));
            obj.insert(String::from("bindings"), Value::Array(bindings));
        }

        if !resolved_artifacts.is_empty() || obj.contains_key("artifacts") {
            obj.remove("artifacts");
            let mut bindings = take_bindings_array(&obj)?;
            bindings.retain(|b| b.get("type").and_then(Value::as_str) != Some("artifacts"));
            for art in &resolved_artifacts {
                if bindings.iter().any(|b| {
                    b.get("name").and_then(Value::as_str).is_some_and(|n| n.trim() == art.name)
                }) {
                    return Err(BundleError::InvalidMetadata(format!(
                        "Artifacts binding name {} collides with an existing binding",
                        art.name
                    )));
                }
                bindings.push(json!({
                    "type": "artifacts",
                    "name": art.name,
                    "namespace": art.namespace,
                }));
            }
            obj.insert(String::from("bindings"), Value::Array(bindings));
        }

        if !wrangler_kv.is_empty() || has_wrangler_kv {
            obj.remove("kv_namespaces");
            let mut bindings = take_bindings_array(&obj)?;
            // Reject collisions between resolved KV names and any non-KV binding.
            for kv in &wrangler_kv {
                if bindings.iter().any(|b| {
                    b.get("type").and_then(Value::as_str) != Some("kv_namespace")
                        && b.get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|n| n.trim() == kv.name)
                }) {
                    return Err(BundleError::InvalidMetadata(format!(
                        "KV binding name {} collides with an existing binding",
                        kv.name
                    )));
                }
            }
            // Merge/override matching kv_namespace entries while preserving unrelated ones.
            for kv in &wrangler_kv {
                if let Some(existing) = bindings.iter_mut().find(|b| {
                    b.get("type").and_then(Value::as_str) == Some("kv_namespace")
                        && b.get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|n| n.trim() == kv.name)
                }) {
                    if let Some(map) = existing.as_object_mut() {
                        map.insert(String::from("name"), Value::String(kv.name.clone()));
                        map.insert(
                            String::from("namespace_id"),
                            Value::String(kv.namespace_id.clone()),
                        );
                    }
                } else {
                    bindings.push(json!({
                        "type": "kv_namespace",
                        "name": kv.name,
                        "namespace_id": kv.namespace_id,
                    }));
                }
            }
            obj.insert(String::from("bindings"), Value::Array(bindings));
        }

        serde_json::to_vec(&Value::Object(obj))
            .map_err(|e| BundleError::InvalidMetadata(e.to_string()))
    }

    /// Builds Worker upload metadata JSON, preserving existing fields, `secret_text` retention,
    /// and optionally binding D1, Workers AI, and Artifacts bindings without mutating `self.metadata`.
    pub fn upload_metadata_with_all_bindings(
        &self,
        database_id: Option<&str>,
        ai_binding: Option<&str>,
        artifacts_bindings: &[ArtifactsBinding],
    ) -> Result<Vec<u8>, BundleError> {
        self.upload_metadata_with(&UploadBindings {
            database_id,
            ai_binding,
            artifacts_bindings,
            kv_bindings: &[],
        })
    }

    /// Builds Worker upload metadata JSON, preserving existing fields, `secret_text` retention,
    /// and optionally binding a provisioned D1 `database_id` and/or Workers AI binding without
    /// mutating `self.metadata`.
    pub fn upload_metadata_with_bindings(
        &self,
        database_id: Option<&str>,
        ai_binding: Option<&str>,
    ) -> Result<Vec<u8>, BundleError> {
        self.upload_metadata_with_all_bindings(database_id, ai_binding, &[])
    }

    /// Builds Worker upload metadata JSON, preserving existing fields, `secret_text` retention,
    /// and optionally binding a provisioned D1 `database_id` without mutating `self.metadata`.
    pub fn upload_metadata_with_d1(
        &self,
        database_id: Option<&str>,
    ) -> Result<Vec<u8>, BundleError> {
        self.upload_metadata_with_bindings(database_id, None)
    }

    /// Builds Worker upload metadata JSON, preserving existing fields plus `secret_text` retention.
    pub fn upload_metadata(&self) -> Result<Vec<u8>, BundleError> {
        self.upload_metadata_with_d1(None)
    }

    fn build_multipart_with_boundary(
        &self,
        boundary: &str,
        decoded: &[(&Module, Vec<u8>)],
        meta_bytes: &[u8],
    ) -> Result<(String, Vec<u8>), BundleError> {
        let needle = boundary.as_bytes();
        if contains_bytes(meta_bytes, needle) {
            return Err(BundleError::BoundaryCollision);
        }
        for (_, raw) in decoded {
            if contains_bytes(raw, needle) {
                return Err(BundleError::BoundaryCollision);
            }
        }

        let mut body = Vec::new();
        let meta_head = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n"
        );
        body.extend_from_slice(meta_head.as_bytes());
        body.extend_from_slice(meta_bytes);
        body.extend_from_slice(b"\r\n");

        for (module, raw) in decoded {
            let part_head = format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{0}\"; filename=\"{0}\"\r\nContent-Type: {1}\r\n\r\n",
                module.name,
                module.content_type.trim()
            );
            body.extend_from_slice(part_head.as_bytes());
            body.extend_from_slice(raw);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        Ok((format!("multipart/form-data; boundary={boundary}"), body))
    }

    /// Verifies the bundle and builds `(Content-Type, multipart body)` with optional D1, AI,
    /// Artifacts, and KV namespace bindings.
    pub fn form_with(
        &self,
        bindings: &UploadBindings<'_>,
    ) -> Result<(String, Vec<u8>), BundleError> {
        let decoded = self.decode_and_verify()?;
        let meta_bytes = self.upload_metadata_with(bindings)?;
        for _ in 0..8 {
            let boundary = random_boundary()?;
            match self.build_multipart_with_boundary(&boundary, &decoded, &meta_bytes) {
                Ok(out) => return Ok(out),
                Err(BundleError::BoundaryCollision) => continue,
                Err(err) => return Err(err),
            }
        }
        Err(BundleError::BoundaryCollision)
    }

    /// Verifies the bundle and builds `(Content-Type, multipart body)` with optional D1, AI, and
    /// Artifacts bindings.
    pub fn form_with_all_bindings(
        &self,
        database_id: Option<&str>,
        ai_binding: Option<&str>,
        artifacts_bindings: &[ArtifactsBinding],
    ) -> Result<(String, Vec<u8>), BundleError> {
        self.form_with(&UploadBindings {
            database_id,
            ai_binding,
            artifacts_bindings,
            kv_bindings: &[],
        })
    }

    /// Verifies the bundle and builds `(Content-Type, multipart body)` with optional D1 and AI bindings.
    pub fn form_with_bindings(
        &self,
        database_id: Option<&str>,
        ai_binding: Option<&str>,
    ) -> Result<(String, Vec<u8>), BundleError> {
        self.form_with_all_bindings(database_id, ai_binding, &[])
    }

    /// Verifies the bundle and builds `(Content-Type, multipart body)` with optional D1 binding ID.
    pub fn form_with_d1_binding(
        &self,
        database_id: Option<&str>,
    ) -> Result<(String, Vec<u8>), BundleError> {
        self.form_with_bindings(database_id, None)
    }

    /// Verifies the bundle and builds `(Content-Type header, multipart body bytes)` for Cloudflare upload.
    pub fn form(&self) -> Result<(String, Vec<u8>), BundleError> {
        self.form_with_d1_binding(None)
    }
}

fn random_boundary() -> Result<String, BundleError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| BundleError::RandomFailed(e.to_string()))?;
    let mut out = String::with_capacity(48);
    out.push_str("CharacterKitBundle");
    for byte in bytes {
        use fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_bundle() -> Bundle {
        let worker_bytes = b"export default { fetch() { return new Response('ok'); } };";
        let helper_bytes = b"export const version = 1;";
        let sql_2 = "CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY);";
        let sql_1 = "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY);";
        let mut bundle = Bundle {
            main_module: String::from("index.mjs"),
            modules: vec![
                Module {
                    name: String::from("index.mjs"),
                    content_type: String::from("application/javascript+module"),
                    content_base64: STANDARD.encode(worker_bytes),
                    sha256: sha256_hex(worker_bytes),
                },
                Module {
                    name: String::from("helper.mjs"),
                    content_type: String::from("application/javascript+module"),
                    content_base64: STANDARD.encode(helper_bytes),
                    sha256: sha256_hex(helper_bytes),
                },
            ],
            metadata: json!({
                "compatibility_date": "2026-12-01",
                "d1_databases": [{ "binding": "DB" }],
            }),
            migrations: vec![
                MigrationFile {
                    name: String::from("0002_items.sql"),
                    sql: sql_2.to_owned(),
                    sha256: sha256_hex(sql_2.as_bytes()),
                },
                MigrationFile {
                    name: String::from("0001_users.sql"),
                    sql: sql_1.to_owned(),
                    sha256: sha256_hex(sql_1.as_bytes()),
                },
            ],
            manifest_sha256: String::new(),
        };
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();
        bundle
    }

    #[test]
    fn canonical_json_and_bundle_verify_round_trip() {
        let a = json!({ "b": 1, "a": { "d": true, "c": [2, 3] } });
        let b = json!({ "a": { "c": [2, 3], "d": true }, "b": 1 });
        assert_eq!(canonical_json(&a), canonical_json(&b));
        assert_eq!(canonical_sha256(&a), canonical_sha256(&b));

        let bundle = sample_bundle();
        let raw = serde_json::to_string(&bundle).unwrap();
        let parsed = Bundle::from_json(&raw).unwrap();
        assert_eq!(parsed.modules.len(), 2);

        let plan = parsed.migration_plan();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0].name, "0001_users.sql");
        assert_eq!(plan[1].name, "0002_items.sql");
    }

    #[test]
    fn tamper_traversal_duplicates_and_limits_are_rejected() {
        let mut tampered_mod = sample_bundle();
        tampered_mod.modules[0].content_base64 = STANDARD.encode(b"export default {};");
        assert!(matches!(tampered_mod.verify(), Err(BundleError::HashMismatch(_))));

        let mut tampered_mig = sample_bundle();
        tampered_mig.migrations[0].sql.push_str(" -- evil");
        assert!(matches!(tampered_mig.verify(), Err(BundleError::HashMismatch(_))));

        let mut tampered_manifest = sample_bundle();
        tampered_manifest.manifest_sha256 = "0".repeat(64);
        assert!(matches!(tampered_manifest.verify(), Err(BundleError::HashMismatch(_))));

        let mut bad_name = sample_bundle();
        bad_name.modules[1].name = String::from("../escape.mjs");
        assert!(matches!(bad_name.verify(), Err(BundleError::InvalidName(_))));

        let mut slash_name = sample_bundle();
        slash_name.modules[1].name = String::from("dir/file.mjs");
        assert!(matches!(slash_name.verify(), Err(BundleError::InvalidName(_))));

        let mut dup_mod = sample_bundle();
        dup_mod.modules[1].name = String::from("index.mjs");
        assert!(matches!(dup_mod.verify(), Err(BundleError::DuplicateName(_))));

        let mut missing_main = sample_bundle();
        missing_main.main_module = String::from("missing.mjs");
        assert!(matches!(missing_main.verify(), Err(BundleError::MissingMainModule)));

        let mut too_many = sample_bundle();
        while too_many.modules.len() <= MAX_MODULES {
            let mut m = too_many.modules[1].clone();
            m.name = format!("extra-{}.mjs", too_many.modules.len());
            too_many.modules.push(m);
        }
        assert!(matches!(too_many.verify(), Err(BundleError::SizeLimit(_))));
    }

    #[test]
    fn upload_metadata_and_multipart_form_preserve_keep_bindings_and_guard_boundaries() {
        let mut bundle = sample_bundle();
        bundle.metadata = json!({ "keep_bindings": ["kv_namespaces"] });
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();

        let meta_bytes = bundle.upload_metadata().unwrap();
        let meta_json: Value = serde_json::from_slice(&meta_bytes).unwrap();
        assert_eq!(meta_json["main_module"], "index.mjs");
        assert_eq!(meta_json["keep_bindings"], json!(["kv_namespaces", "secret_text"]));

        let d1_uuid = "11111111-2222-4333-8444-555555555555";
        let bound_meta = bundle.upload_metadata_with_d1(Some(d1_uuid)).unwrap();
        let bound_json: Value = serde_json::from_slice(&bound_meta).unwrap();
        assert_eq!(bound_json["bindings"][0]["type"], "d1");
        assert_eq!(bound_json["bindings"][0]["name"], "DB");
        assert_eq!(bound_json["bindings"][0]["id"], d1_uuid);

        let (_bound_ct, bound_body) = bundle.form_with_d1_binding(Some(d1_uuid)).unwrap();
        assert!(String::from_utf8_lossy(&bound_body).contains(d1_uuid));

        let mut bad_keep = sample_bundle();
        bad_keep.metadata = json!({ "keep_bindings": "secret_text" });
        bad_keep.manifest_sha256 = bad_keep.expected_manifest_sha256();
        assert!(matches!(
            bad_keep.form_with_d1_binding(Some(d1_uuid)),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Multiple placeholder D1 bindings without IDs both receive the selected UUID.
        let mut two_placeholders = sample_bundle();
        two_placeholders.metadata = json!({
            "bindings": [
                { "type": "d1", "name": "DB" },
                { "type": "d1", "name": "AUDIT", "id": "pending" }
            ]
        });
        two_placeholders.manifest_sha256 = two_placeholders.expected_manifest_sha256();
        let multi_meta: Value = serde_json::from_slice(
            &two_placeholders.upload_metadata_with_d1(Some(d1_uuid)).unwrap(),
        )
        .unwrap();
        assert_eq!(multi_meta["bindings"][0]["id"], d1_uuid);
        assert_eq!(multi_meta["bindings"][1]["id"], d1_uuid);

        // Secondary D1 binding with an already valid UUID stays intact while placeholder fills.
        let secondary_uuid = "99999999-8888-4777-8666-555555555555";
        let mut mixed_d1 = sample_bundle();
        mixed_d1.metadata = json!({
            "bindings": [
                { "type": "d1", "name": "DB" },
                { "type": "d1", "name": "AUDIT", "id": secondary_uuid }
            ]
        });
        mixed_d1.manifest_sha256 = mixed_d1.expected_manifest_sha256();
        let mixed_meta: Value =
            serde_json::from_slice(&mixed_d1.upload_metadata_with_d1(Some(d1_uuid)).unwrap())
                .unwrap();
        assert_eq!(mixed_meta["bindings"][0]["id"], d1_uuid);
        assert_eq!(mixed_meta["bindings"][1]["id"], secondary_uuid);

        let (ct, body) = bundle.form().unwrap();
        assert!(ct.starts_with("multipart/form-data; boundary=CharacterKitBundle"));
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains(r#"name="metadata""#));
        assert!(text.contains(r#"name="index.mjs"; filename="index.mjs""#));
        assert!(text.contains(r#"name="helper.mjs"; filename="helper.mjs""#));

        // Direct collision guard test with deterministic boundary matching module payload.
        let decoded = bundle.decode_and_verify().unwrap();
        let err = bundle
            .build_multipart_with_boundary("export default", &decoded, &meta_bytes)
            .unwrap_err();
        assert_eq!(err, BundleError::BoundaryCollision);
    }

    #[test]
    fn worker_binding_name_validation_and_ai_binding_discovery() {
        assert_eq!(validate_worker_binding_name("  AI ").unwrap(), "AI");
        assert_eq!(validate_worker_binding_name("_ai_2").unwrap(), "_ai_2");
        assert!(matches!(validate_worker_binding_name(""), Err(BundleError::InvalidMetadata(_))));
        assert!(matches!(
            validate_worker_binding_name("   "),
            Err(BundleError::InvalidMetadata(_))
        ));
        assert!(matches!(
            validate_worker_binding_name("1AI"),
            Err(BundleError::InvalidMetadata(_))
        ));
        assert!(matches!(
            validate_worker_binding_name("bad-name"),
            Err(BundleError::InvalidMetadata(_))
        ));
        let max_len = "A".repeat(64);
        assert_eq!(validate_worker_binding_name(&max_len).unwrap(), max_len);
        let too_long = "A".repeat(65);
        assert!(matches!(
            validate_worker_binding_name(&too_long),
            Err(BundleError::InvalidMetadata(_))
        ));

        let mut none_bundle = sample_bundle();
        assert_eq!(none_bundle.ai_binding_name(), None);

        none_bundle.metadata = json!({
            "bindings": [{ "type": "d1", "name": "DB" }, { "type": "ai", "name": "WORKERS_AI" }],
            "ai": { "binding": "FALLBACK_AI" },
        });
        assert_eq!(none_bundle.ai_binding_name().as_deref(), Some("WORKERS_AI"));

        none_bundle.metadata = json!({ "ai": { "binding": "WRANGLER_AI" } });
        assert_eq!(none_bundle.ai_binding_name().as_deref(), Some("WRANGLER_AI"));

        none_bundle.metadata = json!({ "ai": { "binding": "bad-name" } });
        assert_eq!(none_bundle.ai_binding_name(), None);
    }

    #[test]
    fn upload_metadata_with_bindings_normalizes_ai_and_preserves_d1() {
        let d1_uuid = "11111111-2222-4333-8444-555555555555";

        // AI binding without D1, normalizing Wrangler-style metadata.ai.
        let mut wrangler_bundle = sample_bundle();
        wrangler_bundle.metadata = json!({
            "compatibility_date": "2026-12-01",
            "ai": { "binding": "AI" },
        });
        wrangler_bundle.manifest_sha256 = wrangler_bundle.expected_manifest_sha256();
        let meta_no_d1: Value = serde_json::from_slice(
            &wrangler_bundle.upload_metadata_with_bindings(None, None).unwrap(),
        )
        .unwrap();
        assert!(meta_no_d1.get("ai").is_none());
        assert_eq!(meta_no_d1["keep_bindings"], json!(["secret_text"]));
        assert_eq!(meta_no_d1["bindings"], json!([{ "type": "ai", "name": "AI" }]));

        // Explicit AI binding with D1 deduplicates existing AI bindings and preserves non-AI bindings.
        let mut dedup_bundle = sample_bundle();
        dedup_bundle.metadata = json!({
            "ai": { "binding": "OLD_AI" },
            "bindings": [
                { "type": "kv_namespace", "name": "KV", "namespace_id": "ns-1" },
                { "type": "ai", "name": "AI_1" },
                { "type": "ai", "name": "AI_2" }
            ],
        });
        dedup_bundle.manifest_sha256 = dedup_bundle.expected_manifest_sha256();
        let meta_with_both: Value = serde_json::from_slice(
            &dedup_bundle
                .upload_metadata_with_bindings(Some(d1_uuid), Some(" CUSTOM_AI "))
                .unwrap(),
        )
        .unwrap();
        assert!(meta_with_both.get("ai").is_none());
        assert_eq!(
            meta_with_both["bindings"],
            json!([
                { "type": "kv_namespace", "name": "KV", "namespace_id": "ns-1" },
                { "type": "d1", "name": "DB", "id": d1_uuid },
                { "type": "ai", "name": "CUSTOM_AI" }
            ])
        );

        let (ct, body) = dedup_bundle.form_with_bindings(Some(d1_uuid), Some("CUSTOM_AI")).unwrap();
        assert!(ct.starts_with("multipart/form-data; boundary=CharacterKitBundle"));
        let body_text = String::from_utf8_lossy(&body);
        assert!(body_text.contains("CUSTOM_AI"));
        assert!(body_text.contains(d1_uuid));

        // Invalid explicit AI binding is rejected.
        assert!(matches!(
            dedup_bundle.upload_metadata_with_bindings(None, Some("not-valid")),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Duplicate/whitespace `type == "ai"` entries in `metadata.bindings` are normalized by (None, None),
        // and any top-level Wrangler `"ai"` key is removed.
        let mut norm_bundle = sample_bundle();
        norm_bundle.metadata = json!({
            "ai": { "binding": "WRANGLER_AI" },
            "bindings": [
                { "type": "ai", "name": " AI " },
                { "type": "ai", "name": "AI" }
            ],
        });
        norm_bundle.manifest_sha256 = norm_bundle.expected_manifest_sha256();
        let norm_meta: Value =
            serde_json::from_slice(&norm_bundle.upload_metadata_with_bindings(None, None).unwrap())
                .unwrap();
        assert!(norm_meta.get("ai").is_none());
        assert_eq!(norm_meta["bindings"], json!([{ "type": "ai", "name": "AI" }]));

        // Conflicting multiple `type == "ai"` bindings fail unless overridden by an explicit `ai_binding`.
        let mut conflicting_ai = sample_bundle();
        conflicting_ai.metadata = json!({
            "bindings": [
                { "type": "ai", "name": "AI_1" },
                { "type": "ai", "name": "AI_2" }
            ],
        });
        conflicting_ai.manifest_sha256 = conflicting_ai.expected_manifest_sha256();
        assert_eq!(conflicting_ai.ai_binding_name(), None);
        assert!(matches!(
            conflicting_ai.upload_metadata_with_bindings(None, None),
            Err(BundleError::InvalidMetadata(_))
        ));
        let overridden: Value = serde_json::from_slice(
            &conflicting_ai.upload_metadata_with_bindings(None, Some("OVERRIDE_AI")).unwrap(),
        )
        .unwrap();
        assert_eq!(overridden["bindings"], json!([{ "type": "ai", "name": "OVERRIDE_AI" }]));

        // Invalid `type == "ai"` binding entry and invalid `metadata.ai` shapes are rejected.
        let mut bad_binding_ai = sample_bundle();
        bad_binding_ai.metadata = json!({
            "bindings": [{ "type": "ai", "name": "bad-name" }],
        });
        bad_binding_ai.manifest_sha256 = bad_binding_ai.expected_manifest_sha256();
        assert!(matches!(
            bad_binding_ai.form_with_bindings(None, None),
            Err(BundleError::InvalidMetadata(_))
        ));

        for bad_ai in
            [json!("AI"), json!({}), json!({ "binding": 42 }), json!({ "binding": "bad-name" })]
        {
            let mut invalid_wrangler = sample_bundle();
            invalid_wrangler.metadata = json!({ "ai": bad_ai });
            invalid_wrangler.manifest_sha256 = invalid_wrangler.expected_manifest_sha256();
            assert!(matches!(
                invalid_wrangler.upload_metadata_with_bindings(None, None),
                Err(BundleError::InvalidMetadata(_))
            ));
        }

        // Collision with D1 ("DB") or pre-existing non-AI binding is rejected in preflight `form_with_bindings`.
        let mut d1_collision = sample_bundle();
        d1_collision.metadata = json!({ "d1_databases": [{ "binding": "DB" }] });
        d1_collision.manifest_sha256 = d1_collision.expected_manifest_sha256();
        assert!(matches!(
            d1_collision.form_with_bindings(Some(d1_uuid), Some(" DB ")),
            Err(BundleError::InvalidMetadata(_))
        ));

        let mut kv_collision = sample_bundle();
        kv_collision.metadata = json!({
            "bindings": [{ "type": "kv_namespace", "name": "ASSETS", "namespace_id": "ns-1" }],
        });
        kv_collision.manifest_sha256 = kv_collision.expected_manifest_sha256();
        assert!(matches!(
            kv_collision.form_with_bindings(None, Some("ASSETS")),
            Err(BundleError::InvalidMetadata(_))
        ));
    }

    #[test]
    fn artifacts_bindings_normalize_validate_and_guard_collisions() {
        let d1_uuid = "11111111-2222-4333-8444-555555555555";
        let mut bundle = sample_bundle();
        bundle.metadata = json!({
            "compatibility_date": "2026-12-01",
            "artifacts": [{ "binding": "ARTIFACTS", "namespace": "hero-vault" }],
        });
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();

        let parsed = bundle.artifacts_bindings().unwrap();
        assert_eq!(
            parsed,
            vec![ArtifactsBinding {
                name: String::from("ARTIFACTS"),
                namespace: String::from("hero-vault"),
            }]
        );

        let meta: Value = serde_json::from_slice(
            &bundle
                .upload_metadata_with_all_bindings(
                    Some(d1_uuid),
                    Some("AI"),
                    &[ArtifactsBinding {
                        name: String::from("SECONDARY_VAULT"),
                        namespace: String::from("team_docs.v1"),
                    }],
                )
                .unwrap(),
        )
        .unwrap();
        assert!(meta.get("artifacts").is_none());
        assert_eq!(
            meta["bindings"],
            json!([
                { "type": "d1", "name": "DB", "id": d1_uuid },
                { "type": "ai", "name": "AI" },
                { "type": "artifacts", "name": "ARTIFACTS", "namespace": "hero-vault" },
                { "type": "artifacts", "name": "SECONDARY_VAULT", "namespace": "team_docs.v1" }
            ])
        );

        let (_ct, form_body) =
            bundle.form_with_all_bindings(Some(d1_uuid), Some("AI"), &[]).unwrap();
        assert!(String::from_utf8_lossy(&form_body).contains("hero-vault"));

        // Invalid namespace or binding name rejected.
        assert!(matches!(
            validate_artifacts_binding("ARTIFACTS", "a"),
            Err(BundleError::InvalidMetadata(_))
        ));
        assert!(matches!(
            validate_artifacts_binding("1BAD", "valid-ns"),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Conflicting duplicate Artifacts binding namespace rejected.
        assert!(matches!(
            bundle.upload_metadata_with_all_bindings(
                None,
                None,
                &[ArtifactsBinding {
                    name: String::from("ARTIFACTS"),
                    namespace: String::from("other-ns"),
                }],
            ),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Collision with D1 and AI binding names rejected.
        assert!(matches!(
            bundle.upload_metadata_with_all_bindings(
                Some(d1_uuid),
                None,
                &[ArtifactsBinding {
                    name: String::from("DB"),
                    namespace: String::from("valid-ns"),
                }],
            ),
            Err(BundleError::InvalidMetadata(_))
        ));
        assert!(matches!(
            bundle.upload_metadata_with_all_bindings(
                None,
                Some("AI"),
                &[ArtifactsBinding {
                    name: String::from("AI"),
                    namespace: String::from("valid-ns"),
                }],
            ),
            Err(BundleError::InvalidMetadata(_))
        ));
    }

    #[test]
    fn kv_bindings_normalize_fill_placeholders_reject_conflicts_and_collisions() {
        let kv_id_a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let kv_id_b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        let kv_id_c = "cccccccccccccccccccccccccccccccc";
        let d1_uuid = "11111111-2222-4333-8444-555555555555";

        let mut bundle = sample_bundle();
        bundle.metadata = json!({
            "compatibility_date": "2026-12-01",
            "kv_namespaces": [
                { "binding": "OAUTH_KV", "id": "REPLACE_WITH_KV_ID" },
                { "binding": "CACHE_KV", "id": kv_id_c }
            ],
            "bindings": [
                { "type": "kv_namespace", "name": "LEGACY_KV", "namespace_id": kv_id_b }
            ]
        });
        bundle.manifest_sha256 = bundle.expected_manifest_sha256();

        // Missing replacement for placeholder ID fails closed.
        assert!(matches!(
            bundle.upload_metadata_with(&UploadBindings::default()),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Providing override fills placeholder, preserves unrelated existing KV, and removes top-level key.
        let overrides =
            [KvBinding { name: String::from("OAUTH_KV"), namespace_id: kv_id_a.to_owned() }];
        let meta: Value = serde_json::from_slice(
            &bundle
                .upload_metadata_with(&UploadBindings {
                    database_id: Some(d1_uuid),
                    kv_bindings: &overrides,
                    ..UploadBindings::default()
                })
                .unwrap(),
        )
        .unwrap();
        assert!(meta.get("kv_namespaces").is_none());
        let bindings = meta["bindings"].as_array().unwrap();
        assert!(bindings.iter().any(|b| b["type"] == "kv_namespace"
            && b["name"] == "OAUTH_KV"
            && b["namespace_id"] == kv_id_a));
        assert!(bindings.iter().any(|b| b["type"] == "kv_namespace"
            && b["name"] == "CACHE_KV"
            && b["namespace_id"] == kv_id_c));
        assert!(bindings.iter().any(|b| b["type"] == "kv_namespace"
            && b["name"] == "LEGACY_KV"
            && b["namespace_id"] == kv_id_b));

        // Conflicting duplicate override rejected.
        assert!(matches!(
            bundle.upload_metadata_with(&UploadBindings {
                kv_bindings: &[
                    KvBinding { name: String::from("OAUTH_KV"), namespace_id: kv_id_a.to_owned() },
                    KvBinding { name: String::from("OAUTH_KV"), namespace_id: kv_id_b.to_owned() },
                ],
                ..UploadBindings::default()
            }),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Invalid namespace ID rejected.
        assert!(matches!(
            validate_kv_binding("OAUTH_KV", "short"),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Collision with D1 binding rejected.
        assert!(matches!(
            bundle.upload_metadata_with(&UploadBindings {
                database_id: Some(d1_uuid),
                kv_bindings: &[
                    KvBinding { name: String::from("OAUTH_KV"), namespace_id: kv_id_a.to_owned() },
                    KvBinding { name: String::from("DB"), namespace_id: kv_id_b.to_owned() },
                ],
                ..UploadBindings::default()
            }),
            Err(BundleError::InvalidMetadata(_))
        ));

        // Multipart form encodes normalized KV ID.
        let (ct, body) = bundle
            .form_with(&UploadBindings {
                database_id: Some(d1_uuid),
                kv_bindings: &overrides,
                ..UploadBindings::default()
            })
            .unwrap();
        assert!(ct.starts_with("multipart/form-data; boundary=CharacterKitBundle"));
        assert!(String::from_utf8_lossy(&body).contains(kv_id_a));

        // JSON null kv_namespaces does not insert an empty bindings array.
        let mut null_kv = sample_bundle();
        null_kv.metadata = json!({
            "compatibility_date": "2026-12-01",
            "kv_namespaces": null
        });
        null_kv.manifest_sha256 = null_kv.expected_manifest_sha256();
        let null_meta: Value = serde_json::from_slice(
            &null_kv.upload_metadata_with(&UploadBindings::default()).unwrap(),
        )
        .unwrap();
        assert!(null_meta.get("bindings").is_none());
    }
}
