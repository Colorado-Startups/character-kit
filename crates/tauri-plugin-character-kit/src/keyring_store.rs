//! Operating-system keychain adapter implementing `character_kit_core::secrets::SecretStore`.

use character_kit_core::secrets::{SecretError, SecretStore};

/// OS credential manager backend:
/// - macOS / Windows / Linux: `keyring` (`Keychain`, `Credential Manager`, `Secret Service`).
/// - iOS: `apple-native-keyring-store` Protected Data Store (`Keychain Access Groups`).
#[derive(Debug, Default)]
pub struct KeyringStore;

#[cfg(not(target_os = "ios"))]
impl SecretStore for KeyringStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.get(service, key).map(|found| found.is_some())
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        entry.set_password(value).map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }
}

#[cfg(target_os = "ios")]
impl SecretStore for KeyringStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        use keyring_core::api::CredentialStoreApi as _;
        let store = apple_native_keyring_store::protected::Store::new()
            .map_err(|e| SecretError::Backend(e.to_string()))?;
        let entry =
            store.build(service, key, None).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.get(service, key).map(|found| found.is_some())
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        use keyring_core::api::CredentialStoreApi as _;
        let store = apple_native_keyring_store::protected::Store::new()
            .map_err(|e| SecretError::Backend(e.to_string()))?;
        let entry =
            store.build(service, key, None).map_err(|e| SecretError::Backend(e.to_string()))?;
        entry.set_password(value).map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        use keyring_core::api::CredentialStoreApi as _;
        let store = apple_native_keyring_store::protected::Store::new()
            .map_err(|e| SecretError::Backend(e.to_string()))?;
        let entry =
            store.build(service, key, None).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }
}
