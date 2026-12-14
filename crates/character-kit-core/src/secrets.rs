//! Allowlisted native secret storage interface and pure-Rust in-memory backend.
//!
//! Operating-system keychain adapters implement [`SecretStore`] in downstream crates while keeping
//! key allowlists enforced uniformly and never placing secret values into [`SecretError`] or Debug.

use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::Mutex,
};

use serde::Serialize;

/// Why a secret lookup, write, or deletion failed. Never contains secret material.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum SecretError {
    UnknownKey(String),
    InvalidInput(String),
    Backend(String),
}

impl fmt::Display for SecretError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownKey(key) => write!(f, "{key} is not an allowlisted secret key"),
            Self::InvalidInput(msg) | Self::Backend(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for SecretError {}

/// Synchronous credential store interface wrapped by allowlist guards and OS keychain backends.
pub trait SecretStore: Send + Sync {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError>;
    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError>;
    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError>;
    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError>;
}

fn validate_service(service: &str) -> Result<&str, SecretError> {
    let clean = service.trim();
    if clean.is_empty() || clean.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(SecretError::InvalidInput(String::from("Invalid secret service identifier")));
    }
    Ok(clean)
}

/// Enforces an explicit key allowlist before delegating operations to an inner [`SecretStore`].
pub struct AllowlistStore<S: SecretStore> {
    inner: S,
    allowed: HashSet<String>,
}

impl<S: SecretStore> fmt::Debug for AllowlistStore<S> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AllowlistStore")
            .field("allowed_count", &self.allowed.len())
            .finish_non_exhaustive()
    }
}

impl<S: SecretStore> AllowlistStore<S> {
    /// Creates an allowlist wrapper around `inner` permitting only keys in `allowed`.
    pub fn new<I, K>(inner: S, allowed: I) -> Self
    where
        I: IntoIterator<Item = K>,
        K: AsRef<str>,
    {
        let set = allowed.into_iter().map(|k| k.as_ref().to_owned()).collect();
        Self { inner, allowed: set }
    }

    fn check_key<'a>(&self, key: &'a str) -> Result<&'a str, SecretError> {
        if key.is_empty() || !self.allowed.contains(key) {
            return Err(SecretError::UnknownKey(key.to_owned()));
        }
        Ok(key)
    }

    /// Reads an allowlisted secret value, returning `Ok(None)` when unset.
    pub fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        let svc = validate_service(service)?;
        let clean_key = self.check_key(key)?;
        self.inner.get(svc, clean_key)
    }

    /// Returns whether an allowlisted secret currently exists without exposing its value.
    pub fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        let svc = validate_service(service)?;
        let clean_key = self.check_key(key)?;
        self.inner.has(svc, clean_key)
    }

    /// Stores a non-empty value for an allowlisted secret key.
    pub fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        let svc = validate_service(service)?;
        let clean_key = self.check_key(key)?;
        if value.is_empty() || value.contains('\0') {
            return Err(SecretError::InvalidInput(String::from("Invalid secret value")));
        }
        self.inner.set(svc, clean_key, value)
    }

    /// Deletes an allowlisted secret key (idempotent when missing).
    pub fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        let svc = validate_service(service)?;
        let clean_key = self.check_key(key)?;
        self.inner.delete(svc, clean_key)
    }
}

/// Pure-Rust in-memory [`SecretStore`] for unit tests and ephemeral desktop sessions.
#[derive(Default)]
pub struct MemoryStore {
    entries: Mutex<HashMap<(String, String), String>>,
}

impl fmt::Debug for MemoryStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let count = self.entries.lock().map(|g| g.len()).unwrap_or(0);
        f.debug_struct("MemoryStore").field("entries", &count).finish()
    }
}

impl MemoryStore {
    /// Creates an empty in-memory store.
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for MemoryStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Ok(guard.get(&(service.to_owned(), key.to_owned())).cloned())
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Ok(guard.contains_key(&(service.to_owned(), key.to_owned())))
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert((service.to_owned(), key.to_owned()), value.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(&(service.to_owned(), key.to_owned()));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_store_enforces_keys_and_crud_without_leaking_values() {
        let store = AllowlistStore::new(MemoryStore::new(), ["app-secret", "webhook-secret"]);
        let svc = "org.example.character";

        assert!(matches!(store.get(svc, "other"), Err(SecretError::UnknownKey(_))));
        assert!(matches!(store.has(svc, "other"), Err(SecretError::UnknownKey(_))));
        assert!(matches!(store.set(svc, "other", "x"), Err(SecretError::UnknownKey(_))));
        assert!(matches!(store.delete(svc, "other"), Err(SecretError::UnknownKey(_))));
        assert!(matches!(store.set("", "app-secret", "val"), Err(SecretError::InvalidInput(_))));
        assert!(matches!(
            store.set("bad\0svc", "app-secret", "val"),
            Err(SecretError::InvalidInput(_))
        ));
        assert!(matches!(store.set(svc, "app-secret", ""), Err(SecretError::InvalidInput(_))));
        assert!(matches!(
            store.set(svc, "app-secret", "val\0x"),
            Err(SecretError::InvalidInput(_))
        ));

        let mem = MemoryStore::new();
        mem.set(svc, "k", "secret-val-xyz").unwrap();
        assert!(!format!("{mem:?}").contains("secret-val-xyz"));

        assert_eq!(store.get(svc, "app-secret").unwrap(), None);
        assert!(!store.has(svc, "app-secret").unwrap());

        store.set(svc, "app-secret", "super-secret-value").unwrap();
        assert!(store.has(svc, "app-secret").unwrap());
        assert_eq!(store.get(svc, "app-secret").unwrap().as_deref(), Some("super-secret-value"));
        assert!(!format!("{store:?}").contains("super-secret-value"));

        store.delete(svc, "app-secret").unwrap();
        store.delete(svc, "app-secret").unwrap();
        assert!(!store.has(svc, "app-secret").unwrap());
        assert_eq!(store.get(svc, "app-secret").unwrap(), None);
    }
}
