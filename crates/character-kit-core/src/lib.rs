//! Shared native logic for the Colorado Startups character apps.
//!
//! Pure Rust with no Tauri dependency, so every part is tested here against local mock servers.
//! Tokens this crate obtains stay in native memory: no function returns one to a web layer.

pub mod bundle;
pub mod cloudflare;
pub mod github;
pub mod oauth;
