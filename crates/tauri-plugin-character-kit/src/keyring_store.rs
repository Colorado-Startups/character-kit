//! Operating-system keychain adapter implementing `character_kit_core::secrets::SecretStore`.

use character_kit_core::secrets::{SecretError, SecretStore};

/// OS credential manager backend powered by `keyring` (`Keychain`, `Credential Manager`, `Secret Service`).
#[derive(Debug, Default)]
pub struct KeyringStore;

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
