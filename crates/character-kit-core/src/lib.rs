//! Shared native logic for the Colorado Startups Hero Agent apps.
//!
//! Pure Rust with no Tauri dependency, so every part is tested here against local mock servers.
//! Tokens this crate obtains stay in native memory: no function returns one to a web layer.

pub mod approval;
pub mod artifacts;
pub mod bundle;
pub mod cloudflare;
pub mod desk;
pub mod entitlements;
pub mod files;
pub mod github;
pub mod huggingface;
pub mod net;
pub mod oauth;
pub mod pq_auth;
pub mod registry;
mod registry_data;
pub mod room_deploy;
pub mod secrets;
pub mod state;
