//! Size-bounded local JSON state storage backed by atomic file replacement.

use std::{
    fmt,
    fs::File,
    io::{ErrorKind, Read as _},
    path::PathBuf,
};

use serde::Serialize;

use crate::files::{FileError, write_atomic};

/// Default byte limit for persisted app progress state (128 KiB).
pub const DEFAULT_MAX_STATE_BYTES: usize = 128 * 1024;

/// Why reading or saving local JSON state failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum StateError {
    SizeLimit(String),
    InvalidJson(String),
    File(FileError),
    Io(String),
}

impl fmt::Display for StateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SizeLimit(msg) | Self::InvalidJson(msg) | Self::Io(msg) => f.write_str(msg),
            Self::File(err) => err.fmt(f),
        }
    }
}

impl std::error::Error for StateError {}

/// Bounded JSON document store persisted at `path`.
#[derive(Debug, Clone)]
pub struct StateStore {
    pub path: PathBuf,
    pub max_bytes: usize,
}

impl StateStore {
    /// Creates a [`StateStore`] enforcing [`DEFAULT_MAX_STATE_BYTES`].
    pub fn new(path: PathBuf) -> Self {
        Self { path, max_bytes: DEFAULT_MAX_STATE_BYTES }
    }

    /// Creates a [`StateStore`] with a custom positive byte limit (clamped to at least 1 byte).
    pub fn with_max_bytes(path: PathBuf, max_bytes: usize) -> Self {
        Self { path, max_bytes: max_bytes.max(1) }
    }

    /// Loads persisted JSON state (`Ok(None)` when absent), rejecting oversized or invalid files.
    pub fn load(&self) -> Result<Option<String>, StateError> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(StateError::Io(err.to_string())),
        };
        if let Ok(meta) = file.metadata()
            && meta.len() > self.max_bytes as u64
        {
            return Err(StateError::SizeLimit(format!(
                "Stored state exceeds {} bytes limit",
                self.max_bytes
            )));
        }
        let mut buf = Vec::new();
        let cap = (self.max_bytes as u64).saturating_add(1);
        file.take(cap).read_to_end(&mut buf).map_err(|e| StateError::Io(e.to_string()))?;
        if buf.len() > self.max_bytes {
            return Err(StateError::SizeLimit(format!(
                "Stored state exceeds {} bytes limit",
                self.max_bytes
            )));
        }
        let raw = String::from_utf8(buf).map_err(|_| {
            StateError::InvalidJson(String::from("Stored state is not valid UTF-8"))
        })?;
        let _: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|_| StateError::InvalidJson(String::from("Stored state is invalid JSON")))?;
        Ok(Some(raw))
    }

    /// Validates `state_json` size and JSON syntax, then writes it atomically to disk.
    pub fn save(&self, state_json: &str) -> Result<(), StateError> {
        if state_json.len() > self.max_bytes {
            return Err(StateError::SizeLimit(format!(
                "State exceeds {} bytes limit",
                self.max_bytes
            )));
        }
        let _: serde_json::Value = serde_json::from_str(state_json)
            .map_err(|_| StateError::InvalidJson(String::from("Invalid state JSON")))?;
        write_atomic(&self.path, state_json.as_bytes()).map_err(StateError::File)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let mut rand_bytes = [0u8; 8];
        getrandom::fill(&mut rand_bytes).unwrap();
        let mut hex = String::with_capacity(16);
        for b in rand_bytes {
            use fmt::Write as _;
            let _ = write!(&mut hex, "{b:02x}");
        }
        std::env::temp_dir().join(format!("ck-state-{tag}-{hex}"))
    }

    #[test]
    fn state_store_round_trips_and_enforces_json_and_size_limits() {
        let dir = temp_dir("roundtrip");
        let store = StateStore::new(dir.join("app-state.json"));

        assert_eq!(store.load().unwrap(), None);
        assert!(matches!(store.save("{not json"), Err(StateError::InvalidJson(_))));

        let too_big = format!(r#"{{"pad":"{}"}}"#, "x".repeat(DEFAULT_MAX_STATE_BYTES));
        assert!(matches!(store.save(&too_big), Err(StateError::SizeLimit(_))));

        store.save(r#"{"step":3,"ready":true}"#).unwrap();
        assert_eq!(store.load().unwrap().as_deref(), Some(r#"{"step":3,"ready":true}"#));
        store.save(r#"{"step":4,"ready":true}"#).unwrap();
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![String::from("app-state.json")]);

        let small_store = StateStore::with_max_bytes(store.path.clone(), 8);
        assert!(matches!(small_store.load(), Err(StateError::SizeLimit(_))));

        fs::write(&store.path, "{corrupt").unwrap();
        assert!(matches!(store.load(), Err(StateError::InvalidJson(_))));
        fs::write(&store.path, [0xff, 0xfe]).unwrap();
        assert!(matches!(store.load(), Err(StateError::InvalidJson(_))));

        fs::remove_dir_all(&dir).unwrap();
    }
}
