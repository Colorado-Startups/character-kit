//! Filename/path traversal guards and atomic restrictive-permission file writes.

use std::{
    fmt,
    fs::{self, OpenOptions},
    io::Write as _,
    path::{Component, Path, PathBuf},
};

use serde::Serialize;

const MAX_SAVE_NAME_LEN: usize = 180;

/// Why a filename validation, relative path check, or atomic file write failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum FileError {
    InvalidName(String),
    InvalidPath(String),
    Io(String),
    Random(String),
}

impl fmt::Display for FileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidName(msg) | Self::InvalidPath(msg) | Self::Io(msg) | Self::Random(msg) => {
                f.write_str(msg)
            }
        }
    }
}

impl std::error::Error for FileError {}

fn is_windows_reserved_stem(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or("").trim_end();
    let b = base.as_bytes();
    base.eq_ignore_ascii_case("CON")
        || base.eq_ignore_ascii_case("PRN")
        || base.eq_ignore_ascii_case("AUX")
        || base.eq_ignore_ascii_case("NUL")
        || (b.len() == 4
            && (b[..3].eq_ignore_ascii_case(b"COM") || b[..3].eq_ignore_ascii_case(b"LPT"))
            && matches!(b[3], b'1'..=b'9'))
}

fn has_unsafe_filename_char(ch: char) -> bool {
    ch == '\0'
        || ch.is_control()
        || matches!(ch, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')
}

/// Validates a download/save filename against extension allowlists and traversal attacks.
pub fn validate_save_name(name: &str, allowed_extensions: &[&str]) -> Result<String, FileError> {
    if name.is_empty()
        || name.len() > MAX_SAVE_NAME_LEN
        || name.trim().is_empty()
        || name.starts_with('.')
        || name.contains("..")
        || name.chars().any(has_unsafe_filename_char)
    {
        return Err(FileError::InvalidName(format!("Unsupported filename: {name}")));
    }
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return Err(FileError::InvalidName(format!("Missing file extension: {name}")));
    };
    if stem.is_empty() || ext.is_empty() || is_windows_reserved_stem(stem) {
        return Err(FileError::InvalidName(format!("Unsupported filename: {name}")));
    }
    let ok_ext = allowed_extensions.iter().any(|allowed| {
        let clean = allowed.trim().trim_start_matches('.');
        !clean.is_empty() && ext.eq_ignore_ascii_case(clean)
    });
    if !ok_ext {
        return Err(FileError::InvalidName(format!("Unsupported file extension: {name}")));
    }
    Ok(name.to_owned())
}

/// Validates a relative path, rejecting absolute paths, drive prefixes, traversal, and `.git`.
pub fn validate_relative_path(path: &str) -> Result<PathBuf, FileError> {
    if path.is_empty()
        || path.starts_with('/')
        || path.ends_with('/')
        || path.chars().any(|c| has_unsafe_filename_char(c) && c != '/')
    {
        return Err(FileError::InvalidPath(String::from("Invalid relative path")));
    }
    let mut out = PathBuf::new();
    for component in Path::new(path).components() {
        match component {
            Component::Normal(seg) => {
                let s = seg
                    .to_str()
                    .filter(|val| {
                        !val.is_empty()
                            && *val != "."
                            && *val != ".."
                            && !val.eq_ignore_ascii_case(".git")
                            && !is_windows_reserved_stem(val)
                    })
                    .ok_or_else(|| FileError::InvalidPath(String::from("Unsafe path component")))?;
                out.push(s);
            }
            Component::CurDir
            | Component::ParentDir
            | Component::RootDir
            | Component::Prefix(_) => {
                return Err(FileError::InvalidPath(String::from("Traversal or root path blocked")));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err(FileError::InvalidPath(String::from("Empty relative path")));
    }
    Ok(out)
}

fn sync_parent_dir(parent: &Path) -> Result<(), FileError> {
    #[cfg(unix)]
    {
        let dir = fs::File::open(parent).map_err(|e| FileError::Io(e.to_string()))?;
        match dir.sync_all() {
            Ok(()) => {}
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::InvalidInput | std::io::ErrorKind::Unsupported
                ) => {}
            Err(e) => return Err(FileError::Io(e.to_string())),
        }
    }
    #[cfg(not(unix))]
    let _ = parent;
    Ok(())
}

/// Atomically writes `bytes` to `path` via a random same-directory temp file (`0o600` on Unix).
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), FileError> {
    let parent =
        path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| FileError::Io(e.to_string()))?;

    let mut rand_bytes = [0u8; 12];
    getrandom::fill(&mut rand_bytes).map_err(|e| FileError::Random(e.to_string()))?;
    let mut suffix = String::with_capacity(24);
    for b in rand_bytes {
        use fmt::Write as _;
        let _ = write!(&mut suffix, "{b:02x}");
    }
    let tmp_path = parent.join(format!(".tmp-ck-{suffix}"));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp_path).map_err(|e| FileError::Io(e.to_string()))?;

    let write_and_rename = (|| -> Result<(), FileError> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|e| FileError::Io(e.to_string()))?;
        }
        file.write_all(bytes).map_err(|e| FileError::Io(e.to_string()))?;
        file.sync_all().map_err(|e| FileError::Io(e.to_string()))?;
        drop(file);
        fs::rename(&tmp_path, path).map_err(|e| FileError::Io(e.to_string()))?;
        Ok(())
    })();

    if let Err(err) = write_and_rename {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    sync_parent_dir(parent)
}

/// Writes `bytes` directly to a user-selected `NSSavePanel` destination (`0o600` on newly created Unix files),
/// avoiding sibling temp files and parent-dir opens blocked by Mac App Store sandboxes (`user-selected.read-write`).
pub fn write_user_selected(path: &Path, bytes: &[u8]) -> Result<(), FileError> {
    if matches!(fs::symlink_metadata(path), Ok(m) if m.file_type().is_symlink()) {
        return Err(FileError::InvalidPath(String::from("refusing to write to a symbolic link")));
    }
    let mut create = OpenOptions::new();
    create.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        create.mode(0o600);
    }
    let mut file = match create.open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let meta = fs::symlink_metadata(path).map_err(|err| FileError::Io(err.to_string()))?;
            if meta.file_type().is_symlink() {
                return Err(FileError::InvalidPath(String::from(
                    "refusing to write to a symbolic link",
                )));
            }
            let opened = OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)
                .map_err(|err| FileError::Io(err.to_string()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt as _;
                let fmeta = opened.metadata().map_err(|err| FileError::Io(err.to_string()))?;
                if meta.dev() != fmeta.dev() || meta.ino() != fmeta.ino() {
                    return Err(FileError::InvalidPath(String::from(
                        "destination path changed before overwrite",
                    )));
                }
                if fmeta.nlink() > 1 {
                    return Err(FileError::InvalidPath(String::from(
                        "refusing to overwrite a hard-linked file",
                    )));
                }
            }
            opened.set_len(0).map_err(|err| FileError::Io(err.to_string()))?;
            opened
        }
        Err(e) => return Err(FileError::Io(e.to_string())),
    };
    file.write_all(bytes).map_err(|e| FileError::Io(e.to_string()))?;
    file.sync_all().map_err(|e| FileError::Io(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let mut rand_bytes = [0u8; 8];
        getrandom::fill(&mut rand_bytes).unwrap();
        let mut hex = String::with_capacity(16);
        for b in rand_bytes {
            use fmt::Write as _;
            let _ = write!(&mut hex, "{b:02x}");
        }
        std::env::temp_dir().join(format!("ck-files-{tag}-{hex}"))
    }

    #[test]
    fn save_name_and_relative_path_reject_traversal_reserved_and_invalid_extensions() {
        assert_eq!(validate_save_name("Setup.zip", &["zip", "json"]).unwrap(), "Setup.zip");
        assert_eq!(validate_save_name("state.JSON", &[".json"]).unwrap(), "state.JSON");
        assert_eq!(validate_save_name("aaé.json", &["json"]).unwrap(), "aaé.json");
        for bad in [
            "",
            " ",
            ".hidden.zip",
            ".zip",
            "../x.zip",
            "a/b.zip",
            "a\\b.zip",
            "C:evil.json",
            "CON.txt",
            "CON .json",
            "nul.zip",
            "com1.json",
            "com1 .json",
            "run.exe",
        ] {
            assert!(validate_save_name(bad, &["zip", "json"]).is_err(), "{bad} should fail");
        }

        assert_eq!(
            validate_relative_path("src/routes/index.ts").unwrap(),
            PathBuf::from("src/routes/index.ts")
        );
        assert_eq!(validate_relative_path("aaé/file.txt").unwrap(), PathBuf::from("aaé/file.txt"));
        for bad in [
            "",
            "/etc/passwd",
            "C:/evil.txt",
            "a/",
            "../escape",
            "./rel",
            "a\\b",
            ".git/config",
            ".GIT/hooks",
            "dir/NUL.txt",
            "a\0b",
        ] {
            assert!(validate_relative_path(bad).is_err(), "{bad} should fail");
        }
    }

    #[test]
    fn write_atomic_creates_parents_overwrites_cleanly_and_leaves_no_temp_files() {
        let dir = temp_dir("atomic");
        let target = dir.join("nested/config.json");

        write_atomic(&target, br#"{"v":1}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":1}"#);

        write_atomic(&target, br#"{"v":2}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":2}"#);

        let entries: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![String::from("config.json")]);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_user_selected_writes_overwrites_without_siblings_and_rejects_symlinks() {
        let dir = temp_dir("user-selected");
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("export.json");

        write_user_selected(&target, br#"{"v":1}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":1}"#);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        write_user_selected(&target, br#"{"v":2}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":2}"#);

        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![String::from("export.json")]);

        #[cfg(unix)]
        {
            let link = dir.join("sym.json");
            std::os::unix::fs::symlink(&target, &link).unwrap();
            assert!(matches!(
                write_user_selected(&link, br#"bad"#),
                Err(FileError::InvalidPath(_))
            ));
            assert_eq!(fs::read(&target).unwrap(), br#"{"v":2}"#);

            let hard = dir.join("hard.json");
            fs::hard_link(&target, &hard).unwrap();
            assert!(matches!(
                write_user_selected(&hard, br#"bad-hard"#),
                Err(FileError::InvalidPath(_))
            ));
            assert_eq!(fs::read(&target).unwrap(), br#"{"v":2}"#);
        }

        fs::remove_dir_all(&dir).unwrap();
    }
}
