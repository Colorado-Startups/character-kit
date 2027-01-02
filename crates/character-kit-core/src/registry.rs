//! Shared AI-client registry backed by `@colorado-startups/ai-application-connectors/registry/ai-clients.json`
//! (compiled snapshot in [`crate::registry_data`], parity-verified by `registry/registry.test.mjs`).
//!
//! Provides dated desktop config path allowlists for Store filesystem bridges, non-PRC/SSRF
//! MCP endpoint validation, and the 13-client setup snippet bundle builder.

use std::{collections::HashSet, net::IpAddr, sync::OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{net, registry_data::AI_CLIENTS_JSON};

const OS_DESKTOP_HOME_VARIANTS: &[&str] = &[
    "Library/Application Support/Claude/claude_desktop_config.json",
    ".config/Claude/claude_desktop_config.json",
    ".copilot/mcp-config.json",
    ".cursor/mcp.json",
    ".gemini/config/mcp_config.json",
    ".gemini/antigravity/mcp_config.json",
    ".codeium/windsurf/mcp_config.json",
    ".config/kilo/kilo.json",
    "Library/Application Support/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json",
    ".config/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json",
];

const DESKTOP_APPDATA_PATHS: &[&str] = &[
    "Claude/claude_desktop_config.json",
    "devin/mcp_config.json",
    "Zed/settings.json",
    "Block/goose/config/config.yaml",
    "anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json",
];

/// Prohibited PRC-hosted or restricted endpoint domains excluded from remote MCP bundles.
pub const PROHIBITED_ENDPOINT_DOMAINS: &[&str] = &[
    "deepseek.com",
    "moonshot.ai",
    "moonshot.cn",
    "zhipuai.cn",
    "zhipuai.com",
    "bigmodel.cn",
    "baichuan-ai.com",
    "minimax.chat",
    "minimaxi.com",
    "01.ai",
    "aliyun.com",
    "alibabacloud.com",
    "aliyuncs.com",
    "volces.com",
    "bytedance.com",
    "baidu.com",
    "bcebos.com",
    "tencent.com",
    "qcloud.com",
    "huaweicloud.com",
    "sensetime.com",
    "lingyiwanwu.com",
    "gitee.com",
];

/// Prohibited PRC-related hostname tokens blocked even on custom/proxied domains.
pub const PROHIBITED_HOST_TOKENS: &[&str] = &[
    "deepseek",
    "qwen",
    "kimi",
    "moonshot",
    "zhipu",
    "zhipuai",
    "bigmodel",
    "minimax",
    "minimaxi",
    "ernie",
    "doubao",
    "trae",
    "baichuan",
    "sensetime",
    "lingyiwanwu",
];

/// Disallowed third-party AI client domains that do not ship a standard MCP connector surface.
pub const DISALLOWED_CLIENT_DOMAINS: &[&str] = &["bard.google.com", "meta.ai", "ai.meta.com"];

/// Parsed `@colorado-startups/ai-application-connectors/registry/ai-clients.json` catalog.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiClientRegistry {
    pub schema_version: String,
    pub checked_at: String,
    pub clients: Vec<AiClientEntry>,
}

/// One AI desktop or CLI entry from `@colorado-startups/ai-application-connectors/registry/ai-clients.json`.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiClientEntry {
    pub id: String,
    pub aliases: Vec<String>,
    pub name: String,
    pub config_path: String,
    pub config_format: String,
    pub transports: Vec<String>,
    pub store_safe: bool,
    #[serde(default)]
    pub tier: Option<String>,
    #[serde(default)]
    pub oss: bool,
    #[serde(default)]
    pub local_open_weight: bool,
    #[serde(default)]
    pub mcp_apps: bool,
    #[serde(default)]
    pub recommended: bool,
    #[serde(default)]
    pub license_note: Option<String>,
    pub doc_url: String,
    pub checked_at: String,
    pub remote_cli_template: Option<String>,
    pub stdio_cli_template: Option<String>,
    pub deeplink_template: Option<String>,
    pub remote_config_kind: String,
    pub steps_template: Vec<String>,
}

/// A rendered AI client setup configuration snippet for download bundles or Setup UI tabs.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ClientSnippet {
    pub id: String,
    pub name: String,
    pub filename: String,
    pub content: String,
}

static REGISTRY: OnceLock<AiClientRegistry> = OnceLock::new();
static HOME_CONFIG_PATHS: OnceLock<Vec<String>> = OnceLock::new();

/// Returns the parsed static [`AiClientRegistry`] embedded at compile time from [`crate::registry_data::AI_CLIENTS_JSON`].
pub fn ai_clients() -> &'static AiClientRegistry {
    REGISTRY.get_or_init(|| {
        serde_json::from_str(AI_CLIENTS_JSON).expect("embedded ai-clients.json must be valid JSON")
    })
}

fn find_client(id_or_alias: &str) -> Option<&'static AiClientEntry> {
    let needle = id_or_alias.trim().to_ascii_lowercase();
    ai_clients()
        .clients
        .iter()
        .find(|entry| entry.id == needle || entry.aliases.iter().any(|alias| alias == &needle))
}

/// Returns true when `host` is empty, private/loopback/internal IP or hostname, `.cn`, or prohibited.
pub fn is_blocked_mcp_host(host: &str) -> bool {
    let norm = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if norm.is_empty()
        || norm == "localhost"
        || norm.ends_with(".localhost")
        || norm.ends_with(".local")
        || norm.ends_with(".internal")
        || norm.ends_with(".home.arpa")
        || norm == "cn"
        || norm.ends_with(".cn")
        || norm.contains(':')
    {
        return true;
    }
    if let Ok(ip) = norm.parse::<IpAddr>()
        && net::is_blocked_ip(ip)
    {
        return true;
    }
    if norm
        .split('.')
        .any(|label| label.split('-').any(|part| PROHIBITED_HOST_TOKENS.contains(&part)))
    {
        return true;
    }
    PROHIBITED_ENDPOINT_DOMAINS
        .iter()
        .chain(DISALLOWED_CLIENT_DOMAINS.iter())
        .any(|d| norm == *d || norm.ends_with(&format!(".{d}")))
}

/// Validates a remote MCP server URL (`https://`, no credentials, public non-PRC host, optional `/mcp` suffix).
pub fn validate_mcp_url(raw: &str, require_mcp_suffix: bool) -> Result<String, String> {
    if raw.chars().any(|c| c.is_control() || c == '"' || c == '\'' || c == '\\') {
        return Err(String::from("Invalid control or quote characters in /mcp URL"));
    }
    let parsed = url::Url::parse(raw.trim()).map_err(|e| format!("invalid /mcp URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err(String::from("Remote /mcp URL must use https://"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(String::from("Remote /mcp URL cannot embed credentials"));
    }
    let host = parsed.host_str().unwrap_or("");
    if !host.contains('.') || is_blocked_mcp_host(host) {
        return Err(format!("Blocked private, .cn/PRC-hosted, or disallowed host: {host}"));
    }
    if require_mcp_suffix
        && (!parsed.path().ends_with("/mcp")
            || parsed.query().is_some()
            || parsed.fragment().is_some())
    {
        return Err(String::from("Remote /mcp URL must end in /mcp without a query or fragment"));
    }
    Ok(parsed.into())
}

/// Home-relative MCP client config paths derived from `@colorado-startups/ai-application-connectors/registry/ai-clients.json` plus OS variants.
pub fn desktop_config_paths_home() -> &'static [String] {
    HOME_CONFIG_PATHS.get_or_init(|| {
        let mut seen = HashSet::new();
        let mut paths = Vec::new();
        for rel in OS_DESKTOP_HOME_VARIANTS {
            let owned = String::from(*rel);
            if seen.insert(owned.clone()) {
                paths.push(owned);
            }
        }
        for entry in &ai_clients().clients {
            if let Some(rel) = entry.config_path.strip_prefix("~/") {
                let owned = String::from(rel);
                if seen.insert(owned.clone()) {
                    paths.push(owned);
                }
            }
        }
        paths
    })
}

/// Windows `%APPDATA%`-relative MCP client config paths for Store filesystem bridges.
pub fn desktop_config_paths_appdata() -> &'static [&'static str] {
    DESKTOP_APPDATA_PATHS
}

fn display_name(id: &str, fallback: &str) -> String {
    find_client(id).map(|e| e.name.clone()).unwrap_or_else(|| String::from(fallback))
}

fn opencode_schema_url() -> String {
    if let Some(entry) = find_client("opencode")
        && let Ok(base) = url::Url::parse(&entry.doc_url)
        && let Ok(schema) = base.join("/config.json")
    {
        return schema.into();
    }
    String::from("https://opencode.ai/config.json")
}

const DEFAULT_M365_OAUTH_REFERENCE_ID: &str = "colorado-startups-oauth";

/// Returns `true` for Colorado Startups OAuth 2.1-protected HTTPS MCP hosts
/// (`coloradostartups.org`, its subdomains, `photonmountain.co`, and
/// `thermamesa.co`). Standalone `*.workers.dev` and self-hosted endpoints
/// return `false`.
pub fn is_oauth_protected_mcp_url(mcp_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(mcp_url.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()) else {
        return false;
    };
    if host.ends_with(".workers.dev") {
        return false;
    }
    host == "coloradostartups.org"
        || host.ends_with(".coloradostartups.org")
        || host == "photonmountain.co"
        || host == "thermamesa.co"
}

/// Builds the Microsoft 365 Copilot `ai-plugin.json` `auth` block for an MCP
/// runtime. Emits `OAuthPluginVault` (without `client_secret`) when an explicit
/// `oauth_reference_id` is provided or when `mcp_url` targets a Colorado
/// Startups OAuth 2.1 endpoint, and `None` otherwise.
pub fn m365_copilot_auth_json(
    mcp_url: &str,
    oauth_reference_id: Option<&str>,
) -> serde_json::Value {
    let explicit_ref = oauth_reference_id.map(str::trim).filter(|r| !r.is_empty());
    if let Some(reference_id) = explicit_ref {
        return json!({ "type": "OAuthPluginVault", "reference_id": reference_id });
    }
    if is_oauth_protected_mcp_url(mcp_url) {
        return json!({
            "type": "OAuthPluginVault",
            "reference_id": DEFAULT_M365_OAUTH_REFERENCE_ID,
        });
    }
    json!({ "type": "None" })
}

/// Builds the 13 remote MCP client configuration snippets from a validated `/mcp` URL and slug.
pub fn build_remote_client_bundle(
    mcp_url: &str,
    slug: &str,
    default_slug: &str,
    m365_name_for_human: &str,
    copilot_servers_key: &str,
    require_mcp_suffix: bool,
) -> Result<Vec<ClientSnippet>, String> {
    build_remote_client_bundle_with_oauth(
        mcp_url,
        slug,
        default_slug,
        m365_name_for_human,
        copilot_servers_key,
        require_mcp_suffix,
        None,
    )
}

/// Builds the 13 remote MCP client configuration snippets with an optional
/// explicit Microsoft 365 Copilot `OAuthPluginVault` `reference_id`.
pub fn build_remote_client_bundle_with_oauth(
    mcp_url: &str,
    slug: &str,
    default_slug: &str,
    m365_name_for_human: &str,
    copilot_servers_key: &str,
    require_mcp_suffix: bool,
    oauth_reference_id: Option<&str>,
) -> Result<Vec<ClientSnippet>, String> {
    let url = validate_mcp_url(mcp_url, require_mcp_suffix)?;
    let raw_key: String = slug
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let key = if raw_key.is_empty() { default_slug } else { raw_key.as_str() };

    let chatgpt = format!("[mcp_servers.{key}]\nurl = \"{url}\"\nenabled = true\n");
    let claude = json!({
        "mcpServers": {
            key: { "command": "npx", "args": ["-y", "mcp-remote", url] }
        }
    });
    let m365_auth = m365_copilot_auth_json(&url, oauth_reference_id);
    let m365_copilot = json!({
        "schema_version": "v2.4",
        "name_for_human": m365_name_for_human,
        "namespace": key,
        "runtimes": [{ "type": "RemoteMCPServer", "auth": m365_auth, "spec": { "url": url } }]
    });
    let copilot = json!({
        copilot_servers_key: { key: { "type": "http", "url": url } }
    });
    let gemini = json!({ "mcpServers": { key: { "httpUrl": url } } });
    let antigravity = json!({ "mcpServers": { key: { "serverUrl": url } } });
    let grok_build = format!("[mcp_servers.{key}]\nurl = \"{url}\"\nenabled = true\n");
    let devin = json!({ "mcpServers": { key: { "type": "http", "url": url } } });
    let opencode = json!({
        "$schema": opencode_schema_url(),
        "mcp": { key: { "type": "remote", "url": url, "enabled": true } }
    });
    let lm_studio = json!({ "mcpServers": { key: { "type": "http", "url": url } } });
    let anythingllm = json!({ "mcpServers": { key: { "type": "streamable", "url": url } } });
    let goose = format!(
        "extensions:\n  {key}:\n    enabled: true\n    type: streamable_http\n    name: {key}\n    uri: {url}\n"
    );
    let zed = json!({ "context_servers": { key: { "url": url } } });

    Ok(vec![
        ClientSnippet {
            id: String::from("chatgpt"),
            name: String::from("ChatGPT / Codex"),
            filename: String::from("chatgpt-codex.toml"),
            content: chatgpt,
        },
        ClientSnippet {
            id: String::from("claude"),
            name: String::from("Claude Desktop"),
            filename: String::from("claude-desktop.json"),
            content: serde_json::to_string_pretty(&claude).unwrap(),
        },
        ClientSnippet {
            id: String::from("m365-copilot"),
            name: display_name("m365-copilot", "Microsoft 365 Copilot"),
            filename: String::from("m365-copilot.json"),
            content: serde_json::to_string_pretty(&m365_copilot).unwrap(),
        },
        ClientSnippet {
            id: String::from("github-copilot"),
            name: display_name("github-copilot", "GitHub Copilot"),
            filename: String::from("github-copilot.json"),
            content: serde_json::to_string_pretty(&copilot).unwrap(),
        },
        ClientSnippet {
            id: String::from("gemini"),
            name: String::from("Gemini CLI"),
            filename: String::from("gemini.json"),
            content: serde_json::to_string_pretty(&gemini).unwrap(),
        },
        ClientSnippet {
            id: String::from("antigravity"),
            name: String::from("Antigravity"),
            filename: String::from("antigravity.json"),
            content: serde_json::to_string_pretty(&antigravity).unwrap(),
        },
        ClientSnippet {
            id: String::from("grok-build"),
            name: display_name("grok", "xAI Grok Build"),
            filename: String::from("grok-build.toml"),
            content: grok_build,
        },
        ClientSnippet {
            id: String::from("devin"),
            name: String::from("Devin"),
            filename: String::from("devin.json"),
            content: serde_json::to_string_pretty(&devin).unwrap(),
        },
        ClientSnippet {
            id: String::from("opencode"),
            name: display_name("opencode", "OpenCode"),
            filename: String::from("opencode.json"),
            content: serde_json::to_string_pretty(&opencode).unwrap(),
        },
        ClientSnippet {
            id: String::from("lm-studio"),
            name: String::from("LM Studio"),
            filename: String::from("lm-studio.json"),
            content: serde_json::to_string_pretty(&lm_studio).unwrap(),
        },
        ClientSnippet {
            id: String::from("anythingllm"),
            name: String::from("AnythingLLM"),
            filename: String::from("anythingllm.json"),
            content: serde_json::to_string_pretty(&anythingllm).unwrap(),
        },
        ClientSnippet {
            id: String::from("goose"),
            name: display_name("goose", "Goose"),
            filename: String::from("goose.yaml"),
            content: goose,
        },
        ClientSnippet {
            id: String::from("zed"),
            name: display_name("zed", "Zed"),
            filename: String::from("zed.json"),
            content: serde_json::to_string_pretty(&zed).unwrap(),
        },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_embedded_registry_and_desktop_config_paths() {
        let reg = ai_clients();
        assert_eq!(reg.clients.len(), 33);
        assert!(find_client("boodlebox").is_some());
        assert!(find_client("codex").is_some());
        assert!(find_client("warp").is_some());
        assert!(find_client("chatgpt").is_some());
        assert!(find_client("claude-desktop").is_some());
        assert!(find_client("hermes").is_some());
        assert!(find_client("openclaw").is_some());
        assert!(find_client("openhands").is_some());
        assert!(find_client("mistral-vibe").is_some());
        assert!(find_client("kilo").is_some());
        assert!(find_client("cline").is_some());
        assert!(find_client("kiro").is_some());
        assert!(find_client("cursor").is_some());
        assert!(find_client("windsurf").is_some());
        assert!(find_client("jan").is_some());
        assert!(find_client("anythingllm").is_some());
        assert!(find_client("openbot").is_none());

        let home = desktop_config_paths_home();
        for expected in [
            "Library/Application Support/Claude/claude_desktop_config.json",
            ".config/Claude/claude_desktop_config.json",
            ".cursor/mcp.json",
            ".codex/config.toml",
            ".copilot/mcp-config.json",
            ".gemini/config/mcp_config.json",
            ".gemini/settings.json",
            ".gemini/antigravity/mcp_config.json",
            ".config/devin/mcp_config.json",
            ".config/opencode/opencode.json",
            ".config/zed/settings.json",
            ".config/goose/config.yaml",
            ".hermes/config.yaml",
            ".openclaw/openclaw.json",
            ".openhands/mcp.json",
            ".vibe/config.toml",
            ".config/kilo/kilo.jsonc",
            ".config/kilo/kilo.json",
            ".cline/data/settings/cline_mcp_settings.json",
            ".kiro/settings/mcp.json",
            "jan/settings/mcp_config.json",
            ".lmstudio/mcp.json",
            "Library/Application Support/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json",
            ".config/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json",
            ".ollama/mcp_config.json",
            ".grok/config.toml",
            ".codeium/windsurf/mcp_config.json",
        ] {
            assert!(home.iter().any(|p| p == expected), "missing home path: {expected}");
        }
        assert_eq!(desktop_config_paths_appdata().len(), 5);
    }

    #[test]
    fn blocks_private_and_prohibited_mcp_hosts() {
        for bad in [
            "http://insecure.example.org/mcp",
            "https://bad.cn/mcp",
            "https://bard.google.com/mcp",
            "https://meta.ai/mcp",
            "https://minimax.chat/mcp",
            "https://01.ai/mcp",
            "https://zhipuai.com/mcp",
            "https://deepseek.com/mcp",
            "https://moonshot.ai/mcp",
            "https://198.18.0.1/mcp",
            "https://224.0.0.1/mcp",
            "https://127.0.0.1/mcp",
            "https://[::1]/mcp",
        ] {
            assert!(validate_mcp_url(bad, false).is_err(), "expected rejection for {bad}");
        }
        assert!(validate_mcp_url("https://example.workers.dev/", true).is_err());
        assert!(validate_mcp_url("https://example.workers.dev/mcp?x=1", true).is_err());
        assert!(validate_mcp_url("https://example.workers.dev/", false).is_ok());
    }

    #[test]
    fn builds_thirteen_snippets_for_both_copilot_keys() {
        let pro = build_remote_client_bundle(
            "https://perkules.coloradostartups.workers.dev/mcp",
            "perkules",
            "perkules",
            "Perkules Community Perks Hub",
            "mcpServers",
            true,
        )
        .unwrap();
        assert_eq!(pro.len(), 13);
        let copilot_pro = pro.iter().find(|s| s.id == "github-copilot").unwrap();
        assert!(copilot_pro.content.contains("\"mcpServers\""));
        let grok_pro = pro.iter().find(|s| s.id == "grok-build").unwrap();
        assert_eq!(grok_pro.filename, "grok-build.toml");
        assert!(grok_pro.content.contains("[mcp_servers.perkules]"));
        assert!(grok_pro.content.contains("https://perkules.coloradostartups.workers.dev/mcp"));
        let opencode_pro = pro.iter().find(|s| s.id == "opencode").unwrap();
        assert!(opencode_pro.content.contains("https://opencode.ai/config.json"));

        let oss = build_remote_client_bundle(
            "https://perkules.coloradostartups.workers.dev/mcp",
            "perkules",
            "perkules",
            "Perkules Community Perks Hub",
            "servers",
            false,
        )
        .unwrap();
        let copilot_oss = oss.iter().find(|s| s.id == "github-copilot").unwrap();
        assert!(copilot_oss.content.contains("\"servers\""));
        let grok_oss = oss.iter().find(|s| s.id == "grok-build").unwrap();
        assert_eq!(grok_oss.filename, "grok-build.toml");
        assert!(grok_oss.content.contains("[mcp_servers.perkules]"));
        let m365_snippet = oss.iter().find(|s| s.id == "m365-copilot").unwrap();
        let m365_oss: serde_json::Value = serde_json::from_str(&m365_snippet.content).unwrap();
        assert_eq!(m365_oss["runtimes"][0]["auth"]["type"], "None");
    }

    #[test]
    fn m365_copilot_auth_uses_oauth_plugin_vault_for_colorado_startups_endpoints() {
        assert!(!is_oauth_protected_mcp_url("https://perkules.coloradostartups.workers.dev/mcp"));
        assert!(!is_oauth_protected_mcp_url("https://perks.example.org/mcp"));
        assert!(!is_oauth_protected_mcp_url("http://coloradostartups.org/mcp/perkules"));
        assert!(is_oauth_protected_mcp_url("https://coloradostartups.org/mcp/perkules"));
        assert!(is_oauth_protected_mcp_url("https://photonmountain.co/mcp"));
        assert!(is_oauth_protected_mcp_url("https://thermamesa.co/mcp"));
        assert!(is_oauth_protected_mcp_url("https://neuron-basin.coloradostartups.org/mcp"));

        for url in ["https://coloradostartups.org/mcp/perkules", "https://photonmountain.co/mcp"] {
            let bundle = build_remote_client_bundle(
                url,
                "perkules",
                "perkules",
                "Perkules Community Perks Hub",
                "servers",
                false,
            )
            .unwrap();
            let snippet = bundle.iter().find(|s| s.id == "m365-copilot").unwrap();
            let m365: serde_json::Value = serde_json::from_str(&snippet.content).unwrap();
            let auth = &m365["runtimes"][0]["auth"];
            assert_eq!(auth["type"], "OAuthPluginVault");
            assert_eq!(auth["reference_id"], "colorado-startups-oauth");
            assert!(auth.get("client_secret").is_none());
        }

        let custom = build_remote_client_bundle_with_oauth(
            "https://perks.example.org/mcp",
            "perkules",
            "perkules",
            "Perkules Community Perks Hub",
            "servers",
            false,
            Some("custom-vault-ref"),
        )
        .unwrap();
        let custom_snippet = custom.iter().find(|s| s.id == "m365-copilot").unwrap();
        let m365_custom: serde_json::Value = serde_json::from_str(&custom_snippet.content).unwrap();
        assert_eq!(m365_custom["runtimes"][0]["auth"]["type"], "OAuthPluginVault");
        assert_eq!(m365_custom["runtimes"][0]["auth"]["reference_id"], "custom-vault-ref");
        assert!(m365_custom["runtimes"][0]["auth"].get("client_secret").is_none());
    }
}
