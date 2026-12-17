//! Native direct local and BYOK inference runner for Ollama (`127.0.0.1`) and cloud models.
//!
//! Reads BYOK provider keys only inside native Rust code, pins exact official HTTPS endpoints,
//! enforces explicit cloud consent (`5.1.2(i)`), and leaves local/open-weight model selection unrestricted.

use std::fmt;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

/// Maximum UTF-8 byte length permitted for `system_prompt`.
pub const MAX_SYSTEM_PROMPT_BYTES: usize = 16_384;
/// Maximum number of conversation messages accepted in one request.
pub const MAX_MESSAGES: usize = 64;
/// Maximum UTF-8 byte length permitted per message.
pub const MAX_MESSAGE_BYTES: usize = 32_768;
/// Default loopback URL for local Ollama daemon.
pub const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";

const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1/messages";
const OPENAI_URL: &str = "https://api.openai.com/v1/chat/completions";
const GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com";
const OPENROUTER_URL: &str = "https://openrouter.ai/api/v1/chat/completions";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const DEFAULT_MAX_TOKENS: u32 = 2048;

/// Supported AI inference backends for Direct Character Desk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DeskProvider {
    #[serde(rename = "ollama_local")]
    OllamaLocal,
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openai")]
    OpenAi,
    #[serde(rename = "gemini")]
    Gemini,
    #[serde(rename = "openrouter")]
    OpenRouter,
}

impl fmt::Display for DeskProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OllamaLocal => f.write_str("ollama_local"),
            Self::Anthropic => f.write_str("anthropic"),
            Self::OpenAi => f.write_str("openai"),
            Self::Gemini => f.write_str("gemini"),
            Self::OpenRouter => f.write_str("openrouter"),
        }
    }
}

/// Chat turn role accepted by [`DeskMessage`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeskRole {
    System,
    User,
    Assistant,
}

/// One conversation message passed into [`DeskChatRequest`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskMessage {
    pub role: DeskRole,
    pub content: String,
}

/// Request payload sent from the desktop UI to the native `character_desk_chat` command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskChatRequest {
    pub provider: DeskProvider,
    pub model: String,
    pub messages: Vec<DeskMessage>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub character_slug: Option<String>,
    #[serde(default)]
    pub cloud_consent_granted: bool,
    #[serde(default)]
    pub ollama_base_url: Option<String>,
}

/// Structured assistant response returned safely over IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskChatResponse {
    pub provider: DeskProvider,
    pub model: String,
    pub reply: String,
    pub usage_tokens: Option<u64>,
}

/// Returns the fixed OS keychain entry name for cloud BYOK providers (`None` for local Ollama).
pub const fn keychain_account_for_provider(provider: DeskProvider) -> Option<&'static str> {
    match provider {
        DeskProvider::OllamaLocal => None,
        DeskProvider::Anthropic => Some("anthropic_api_key"),
        DeskProvider::OpenAi => Some("openai_api_key"),
        DeskProvider::Gemini => Some("gemini_api_key"),
        DeskProvider::OpenRouter => Some("openrouter_api_key"),
    }
}

fn validate_model_id(raw: &str, provider: DeskProvider) -> Result<String, String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.len() > 128 {
        return Err(String::from("Model identifier must be 1 to 128 characters"));
    }
    if !clean.bytes().all(|b| (0x21..=0x7e).contains(&b))
        || clean.contains('?')
        || clean.contains('#')
        || clean.contains('\\')
        || clean.contains("..")
    {
        return Err(format!("Model identifier contains unsafe characters: {clean}"));
    }
    if provider == DeskProvider::Gemini && clean.contains('/') {
        return Err(String::from("Gemini model identifier cannot contain '/'"));
    }
    Ok(clean.to_owned())
}

/// Validates and normalizes `ollama_base_url`, pinning strictly to local loopback HTTP.
pub fn validate_ollama_base_url(raw: Option<&str>) -> Result<String, String> {
    let candidate = raw.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_OLLAMA_BASE_URL);
    let parsed =
        Url::parse(candidate).map_err(|e| format!("Invalid Ollama base URL ({candidate}): {e}"))?;
    if parsed.scheme() != "http" || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(String::from("Ollama base URL must use http:// without credentials"));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(String::from("Ollama base URL cannot include query parameters or fragments"));
    }
    if !parsed.path().is_empty() && parsed.path() != "/" {
        return Err(String::from("Ollama base URL must point to the root loopback origin"));
    }
    let host = parsed.host_str().unwrap_or("");
    if host != "127.0.0.1" && host != "localhost" && host != "[::1]" && host != "::1" {
        return Err(format!(
            "Ollama local runner only allows loopback hosts (127.0.0.1, localhost, ::1), got: {host}"
        ));
    }
    let formatted_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    let port = parsed.port().unwrap_or(11434);
    Ok(format!("http://{formatted_host}:{port}"))
}

struct CollectedMessages {
    system: Option<String>,
    turns: Vec<DeskMessage>,
}

fn validate_and_collect_messages(req: &DeskChatRequest) -> Result<CollectedMessages, String> {
    if req.messages.is_empty() || req.messages.len() > MAX_MESSAGES {
        return Err(format!("messages must contain 1 to {MAX_MESSAGES} entries"));
    }
    let mut system_parts: Vec<String> = Vec::new();
    if let Some(sys) = req.system_prompt.as_deref() {
        if sys.len() > MAX_SYSTEM_PROMPT_BYTES {
            return Err(format!("systemPrompt exceeds {MAX_SYSTEM_PROMPT_BYTES} byte limit"));
        }
        if !sys.trim().is_empty() {
            system_parts.push(sys.to_owned());
        }
    }

    let mut non_system: Vec<DeskMessage> = Vec::with_capacity(req.messages.len());
    for msg in &req.messages {
        if msg.content.len() > MAX_MESSAGE_BYTES {
            return Err(format!("Message content exceeds {MAX_MESSAGE_BYTES} byte limit"));
        }
        if msg.content.trim().is_empty() {
            return Err(String::from("Message content cannot be empty"));
        }
        if msg.role == DeskRole::System {
            system_parts.push(msg.content.clone());
        } else {
            non_system.push(DeskMessage { role: msg.role, content: msg.content.clone() });
        }
    }

    if non_system.is_empty() {
        return Err(String::from("At least one user or assistant message is required"));
    }

    let combined_system =
        if system_parts.is_empty() { None } else { Some(system_parts.join("\n\n")) };
    Ok(CollectedMessages { system: combined_system, turns: non_system })
}

fn build_openai_chat_messages(
    system_text: Option<String>,
    non_system: Vec<DeskMessage>,
) -> Vec<Value> {
    let mut chat_messages: Vec<Value> = Vec::new();
    if let Some(sys) = system_text {
        chat_messages.push(json!({ "role": "system", "content": sys }));
    }
    for turn in non_system {
        let role_str = match turn.role {
            DeskRole::Assistant => "assistant",
            DeskRole::System => "system",
            DeskRole::User => "user",
        };
        chat_messages.push(json!({ "role": role_str, "content": turn.content }));
    }
    chat_messages
}

/// Validates model, messages, prompt sizes, loopback URL, and cloud consent before Keychain lookup.
pub fn preflight_desk_request(req: &DeskChatRequest) -> Result<(), String> {
    validate_model_id(&req.model, req.provider)?;
    validate_and_collect_messages(req)?;
    if req.provider == DeskProvider::OllamaLocal {
        validate_ollama_base_url(req.ollama_base_url.as_deref())?;
    } else if !req.cloud_consent_granted {
        return Err(String::from(
            "Explicit cloud data-sharing consent (App Store 5.1.2(i)) is required before sending prompts to a cloud provider",
        ));
    }
    Ok(())
}

fn sanitize_error_snippet(body: &str, secret: Option<&str>) -> String {
    let redacted = match secret.map(str::trim).filter(|s| !s.is_empty()) {
        Some(key) => body.replace(key, "[redacted]"),
        None => body.to_owned(),
    };
    let clean: String = redacted.chars().filter(|c| !c.is_control()).take(200).collect();
    clean.trim().to_owned()
}

fn extract_openai_style_response(
    provider: DeskProvider,
    model: &str,
    json: &Value,
) -> Result<DeskChatResponse, String> {
    let reply = json
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("{provider} response did not contain a text choice"))?;
    let usage_tokens =
        json.get("usage").and_then(|u| u.get("total_tokens")).and_then(Value::as_u64);
    Ok(DeskChatResponse {
        provider,
        model: model.to_owned(),
        reply: reply.to_owned(),
        usage_tokens,
    })
}

/// Runs a direct inference call using `&Client` (reusing shared connection pools) and optional keychain key.
pub async fn run_desk_chat(
    client: &Client,
    req: &DeskChatRequest,
    api_key: Option<&str>,
) -> Result<DeskChatResponse, String> {
    run_desk_chat_with_base(client, req, api_key, None).await
}

async fn run_desk_chat_with_base(
    client: &Client,
    req: &DeskChatRequest,
    api_key: Option<&str>,
    test_base_override: Option<&str>,
) -> Result<DeskChatResponse, String> {
    let model = validate_model_id(&req.model, req.provider)?;
    let CollectedMessages { system: system_text, turns: non_system } =
        validate_and_collect_messages(req)?;

    let clean_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if req.provider != DeskProvider::OllamaLocal {
        if !req.cloud_consent_granted {
            return Err(String::from(
                "Explicit cloud data-sharing consent (App Store 5.1.2(i)) is required before sending prompts to a cloud provider",
            ));
        }
        if clean_key.is_none() {
            let key_name = keychain_account_for_provider(req.provider).unwrap_or("api_key");
            return Err(format!("Missing OS keychain API key ({key_name}) for {}", req.provider));
        }
    }

    match req.provider {
        DeskProvider::OllamaLocal => {
            let base = if let Some(over) = test_base_override {
                over.trim_end_matches('/').to_owned()
            } else {
                validate_ollama_base_url(req.ollama_base_url.as_deref())?
            };
            let url = format!("{base}/api/chat");
            let chat_messages = build_openai_chat_messages(system_text, non_system);
            let payload = json!({
                "model": model,
                "stream": false,
                "messages": chat_messages,
            });
            let resp = client
                .post(&url)
                .header("content-type", "application/json")
                .body(payload.to_string())
                .send()
                .await
                .map_err(|e| format!("Failed reaching Ollama at {base}: {e}"))?;
            let status = resp.status();
            let raw = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "Ollama returned HTTP {status}: {}",
                    sanitize_error_snippet(&raw, None)
                ));
            }
            let parsed: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid Ollama JSON response: {e}"))?;
            let reply = parsed
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| String::from("Ollama response did not include message.content"))?;
            let prompt_eval = parsed.get("prompt_eval_count").and_then(Value::as_u64).unwrap_or(0);
            let eval_cnt = parsed.get("eval_count").and_then(Value::as_u64).unwrap_or(0);
            let usage = (prompt_eval + eval_cnt > 0).then_some(prompt_eval + eval_cnt);
            Ok(DeskChatResponse {
                provider: req.provider,
                model,
                reply: reply.to_owned(),
                usage_tokens: usage,
            })
        }
        DeskProvider::Anthropic => {
            let key = clean_key.ok_or_else(|| String::from("Missing Anthropic API key"))?;
            let url = test_base_override
                .map(|b| format!("{}/v1/messages", b.trim_end_matches('/')))
                .unwrap_or_else(|| String::from(ANTHROPIC_URL));
            let msgs: Vec<Value> = non_system
                .into_iter()
                .map(|turn| {
                    json!({
                        "role": if turn.role == DeskRole::Assistant { "assistant" } else { "user" },
                        "content": turn.content,
                    })
                })
                .collect();
            let mut payload = json!({
                "model": model,
                "max_tokens": DEFAULT_MAX_TOKENS,
                "messages": msgs,
            });
            if let Some(sys) = system_text {
                payload["system"] = Value::String(sys);
            }
            let resp = client
                .post(&url)
                .header("x-api-key", key)
                .header("anthropic-version", ANTHROPIC_VERSION)
                .header("content-type", "application/json")
                .body(payload.to_string())
                .send()
                .await
                .map_err(|e| format!("Anthropic request failed: {e}"))?;
            let status = resp.status();
            let raw = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "Anthropic returned HTTP {status}: {}",
                    sanitize_error_snippet(&raw, Some(key))
                ));
            }
            let parsed: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid Anthropic JSON response: {e}"))?;
            let joined_reply = parsed
                .get("content")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|item| item.get("text").and_then(Value::as_str))
                        .collect::<String>()
                })
                .unwrap_or_default();
            let reply = joined_reply.trim();
            if reply.is_empty() {
                return Err(String::from("Anthropic response missing text content"));
            }
            let input_tok = parsed
                .get("usage")
                .and_then(|u| u.get("input_tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let out_tok = parsed
                .get("usage")
                .and_then(|u| u.get("output_tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let usage = (input_tok + out_tok > 0).then_some(input_tok + out_tok);
            Ok(DeskChatResponse {
                provider: req.provider,
                model,
                reply: reply.to_owned(),
                usage_tokens: usage,
            })
        }
        DeskProvider::Gemini => {
            let key = clean_key.ok_or_else(|| String::from("Missing Gemini API key"))?;
            let base = test_base_override.unwrap_or(GEMINI_BASE_URL).trim_end_matches('/');
            let url = format!("{base}/v1beta/models/{model}:generateContent");
            let contents: Vec<Value> = non_system
                .into_iter()
                .map(|turn| {
                    json!({
                        "role": if turn.role == DeskRole::Assistant { "model" } else { "user" },
                        "parts": [{ "text": turn.content }],
                    })
                })
                .collect();
            let mut payload = json!({ "contents": contents });
            if let Some(sys) = system_text {
                payload["systemInstruction"] = json!({ "parts": [{ "text": sys }] });
            }
            let resp = client
                .post(&url)
                .header("x-goog-api-key", key)
                .header("content-type", "application/json")
                .body(payload.to_string())
                .send()
                .await
                .map_err(|e| format!("Gemini request failed: {e}"))?;
            let status = resp.status();
            let raw = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "Gemini returned HTTP {status}: {}",
                    sanitize_error_snippet(&raw, Some(key))
                ));
            }
            let parsed: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid Gemini JSON response: {e}"))?;
            let joined_reply = parsed
                .get("candidates")
                .and_then(|c| c.get(0))
                .and_then(|c| c.get("content"))
                .and_then(|c| c.get("parts"))
                .and_then(Value::as_array)
                .map(|parts| {
                    parts
                        .iter()
                        .filter(|p| p.get("thought").and_then(Value::as_bool) != Some(true))
                        .filter_map(|p| p.get("text").and_then(Value::as_str))
                        .collect::<String>()
                })
                .unwrap_or_default();
            let reply = joined_reply.trim();
            if reply.is_empty() {
                return Err(String::from("Gemini response missing candidate text"));
            }
            let usage = parsed
                .get("usageMetadata")
                .and_then(|u| u.get("totalTokenCount"))
                .and_then(Value::as_u64);
            Ok(DeskChatResponse {
                provider: req.provider,
                model,
                reply: reply.to_owned(),
                usage_tokens: usage,
            })
        }
        DeskProvider::OpenAi | DeskProvider::OpenRouter => {
            let key = clean_key.ok_or_else(|| format!("Missing {} API key", req.provider))?;
            let url = match (req.provider, test_base_override) {
                (_, Some(b)) => format!("{}/v1/chat/completions", b.trim_end_matches('/')),
                (DeskProvider::OpenAi, None) => String::from(OPENAI_URL),
                (DeskProvider::OpenRouter, None) => String::from(OPENROUTER_URL),
                _ => unreachable!(),
            };
            let chat_messages = build_openai_chat_messages(system_text, non_system);
            let payload = json!({
                "model": model,
                "messages": chat_messages,
            });
            let resp = client
                .post(&url)
                .bearer_auth(key)
                .header("content-type", "application/json")
                .body(payload.to_string())
                .send()
                .await
                .map_err(|e| format!("{} request failed: {e}", req.provider))?;
            let status = resp.status();
            let raw = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "{} returned HTTP {status}: {}",
                    req.provider,
                    sanitize_error_snippet(&raw, Some(key))
                ));
            }
            let parsed: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid {} JSON response: {e}", req.provider))?;
            extract_openai_style_response(req.provider, &model, &parsed)
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    async fn serve_single_mock_http_with_status(
        status_line: &str,
        response_json: String,
    ) -> (String, tokio::task::JoinHandle<String>) {
        let status_owned = status_line.to_owned();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = sock.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).into_owned();
            let http_resp = format!(
                "HTTP/1.1 {status_owned}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response_json.len(),
                response_json
            );
            sock.write_all(http_resp.as_bytes()).await.unwrap();
            req_text
        });
        (format!("http://{addr}"), handle)
    }

    async fn serve_single_mock_http(
        response_json: String,
    ) -> (String, tokio::task::JoinHandle<String>) {
        serve_single_mock_http_with_status("200 OK", response_json).await
    }

    #[test]
    fn validates_loopback_ollama_consent_prompt_caps_and_allows_any_local_model() {
        assert_eq!(validate_ollama_base_url(None).unwrap(), "http://127.0.0.1:11434");
        assert_eq!(
            validate_ollama_base_url(Some("http://localhost")).unwrap(),
            "http://localhost:11434"
        );
        assert_eq!(
            validate_ollama_base_url(Some("http://localhost:11435/")).unwrap(),
            "http://localhost:11435"
        );
        assert!(validate_ollama_base_url(Some("https://127.0.0.1:11434")).is_err());
        assert!(validate_ollama_base_url(Some("http://169.254.169.254:11434")).is_err());
        assert!(validate_ollama_base_url(Some("http://example.com:11434")).is_err());

        // Indented line-1 content must be preserved rather than stripped.
        let collected = validate_and_collect_messages(&DeskChatRequest {
            provider: DeskProvider::OllamaLocal,
            model: String::from("llama3.2"),
            messages: vec![DeskMessage {
                role: DeskRole::User,
                content: String::from("    fn main() {\n        println!(\"hi\");\n    }"),
            }],
            system_prompt: Some(String::from("  indented: yaml\n  key: value")),
            character_slug: None,
            cloud_consent_granted: false,
            ollama_base_url: None,
        })
        .unwrap();
        assert_eq!(collected.system.as_deref(), Some("  indented: yaml\n  key: value"));
        assert!(collected.turns[0].content.starts_with("    fn main()"));

        // Light guardrails: any open-weight model identifier runs cleanly in local/BYOK mode.
        assert_eq!(validate_model_id("qwen3:8b", DeskProvider::OllamaLocal).unwrap(), "qwen3:8b");
        assert_eq!(
            validate_model_id("deepseek-r1:8b", DeskProvider::OllamaLocal).unwrap(),
            "deepseek-r1:8b"
        );
        assert_eq!(
            validate_model_id("llama3.3:70b", DeskProvider::OpenRouter).unwrap(),
            "llama3.3:70b"
        );

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let client = Client::new();
        rt.block_on(async {
            for provider in [
                DeskProvider::Anthropic,
                DeskProvider::OpenAi,
                DeskProvider::Gemini,
                DeskProvider::OpenRouter,
            ] {
                let err = run_desk_chat_with_base(
                    &client,
                    &DeskChatRequest {
                        provider,
                        model: String::from("test-model"),
                        messages: vec![DeskMessage {
                            role: DeskRole::User,
                            content: String::from("Hello"),
                        }],
                        system_prompt: None,
                        character_slug: Some(String::from("legallas")),
                        cloud_consent_granted: false,
                        ollama_base_url: None,
                    },
                    Some("sk-test-secret"),
                    None,
                )
                .await
                .unwrap_err();
                assert!(err.contains("5.1.2(i)"));
            }

            let over_cap = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::OllamaLocal,
                    model: String::from("llama3.2"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hello"),
                    }],
                    system_prompt: Some("x".repeat(MAX_SYSTEM_PROMPT_BYTES + 1)),
                    character_slug: Some(String::from("legallas")),
                    cloud_consent_granted: false,
                    ollama_base_url: None,
                },
                None,
                None,
            )
            .await
            .unwrap_err();
            assert!(over_cap.contains("byte limit"));
        });
    }

    #[test]
    fn executes_all_five_providers_and_folds_system_prompts_correctly() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let client = Client::new();

        rt.block_on(async {
            // 1. Ollama local
            let (base, handle) = serve_single_mock_http(
                json!({
                    "message": { "role": "assistant", "content": "Review ready." },
                    "prompt_eval_count": 12,
                    "eval_count": 8
                })
                .to_string(),
            )
            .await;
            let res = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::OllamaLocal,
                    model: String::from("llama3.2"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Check NDA"),
                    }],
                    system_prompt: Some(String::from("You are Legallas.")),
                    character_slug: Some(String::from("legallas")),
                    cloud_consent_granted: false,
                    ollama_base_url: None,
                },
                None,
                Some(&base),
            )
            .await
            .unwrap();
            assert_eq!(res.reply, "Review ready.");
            assert_eq!(res.usage_tokens, Some(20));
            let raw_req = handle.await.unwrap();
            assert!(raw_req.contains("POST /api/chat"));
            assert!(raw_req.contains("You are Legallas."));

            // 2. Anthropic folds systemPrompt + role:system messages into top-level `system`
            let (base, handle) = serve_single_mock_http(
                json!({
                    "content": [{ "type": "text", "text": "Clause clear." }],
                    "usage": { "input_tokens": 10, "output_tokens": 5 }
                })
                .to_string(),
            )
            .await;
            let res = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::Anthropic,
                    model: String::from("claude-sonnet-4-5"),
                    messages: vec![
                        DeskMessage {
                            role: DeskRole::System,
                            content: String::from("Extra guard."),
                        },
                        DeskMessage { role: DeskRole::User, content: String::from("Proceed?") },
                    ],
                    system_prompt: Some(String::from("Base role.")),
                    character_slug: None,
                    cloud_consent_granted: true,
                    ollama_base_url: None,
                },
                Some("sk-ant-demo"),
                Some(&base),
            )
            .await
            .unwrap();
            assert_eq!(res.reply, "Clause clear.");
            assert_eq!(res.usage_tokens, Some(15));
            let raw_req = handle.await.unwrap();
            assert!(raw_req.contains("x-api-key: sk-ant-demo"));
            assert!(raw_req.contains("Base role.\\n\\nExtra guard."));

            // 3. Gemini uses x-goog-api-key header (never query string) and folds systemInstruction
            let (base, handle) = serve_single_mock_http(
                json!({
                    "candidates": [{ "content": { "parts": [{ "text": "Gemini reply." }] } }],
                    "usageMetadata": { "totalTokenCount": 42 }
                })
                .to_string(),
            )
            .await;
            let res = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::Gemini,
                    model: String::from("gemini-2.5-flash"),
                    messages: vec![
                        DeskMessage {
                            role: DeskRole::System,
                            content: String::from("Gemini guard."),
                        },
                        DeskMessage { role: DeskRole::User, content: String::from("Summarize") },
                    ],
                    system_prompt: None,
                    character_slug: None,
                    cloud_consent_granted: true,
                    ollama_base_url: None,
                },
                Some("gm-demo-key"),
                Some(&base),
            )
            .await
            .unwrap();
            assert_eq!(res.reply, "Gemini reply.");
            assert_eq!(res.usage_tokens, Some(42));
            let raw_req = handle.await.unwrap();
            assert!(raw_req.contains("x-goog-api-key: gm-demo-key"));
            assert!(!raw_req.contains("key=gm-demo-key"));
            assert!(raw_req.contains("systemInstruction"));

            // 4. OpenAI & OpenRouter
            for (provider, tok) in
                [(DeskProvider::OpenAi, "sk-openai-demo"), (DeskProvider::OpenRouter, "sk-or-demo")]
            {
                let (base, handle) = serve_single_mock_http(
                    json!({
                        "choices": [{ "message": { "content": "OpenAI compat reply." } }],
                        "usage": { "total_tokens": 33 }
                    })
                    .to_string(),
                )
                .await;
                let res = run_desk_chat_with_base(
                    &client,
                    &DeskChatRequest {
                        provider,
                        model: String::from("gpt-5-mini"),
                        messages: vec![DeskMessage {
                            role: DeskRole::User,
                            content: String::from("Hi"),
                        }],
                        system_prompt: None,
                        character_slug: None,
                        cloud_consent_granted: true,
                        ollama_base_url: None,
                    },
                    Some(tok),
                    Some(&base),
                )
                .await
                .unwrap();
                assert_eq!(res.reply, "OpenAI compat reply.");
                assert_eq!(res.usage_tokens, Some(33));
                let raw_req = handle.await.unwrap();
                assert!(raw_req.contains(&format!("authorization: Bearer {tok}")));
            }

            // 5. Multipart Anthropic thinking + whitespace blocks and Gemini thought parts join cleanly
            let (base, handle) = serve_single_mock_http(
                json!({
                    "content": [
                        { "type": "thinking", "thinking": "private chain" },
                        { "type": "text", "text": "   " },
                        { "type": "text", "text": "Part 1 " },
                        { "type": "text", "text": "Part 2." }
                    ]
                })
                .to_string(),
            )
            .await;
            let anth_multi = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::Anthropic,
                    model: String::from("claude-sonnet-4-5"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hi"),
                    }],
                    system_prompt: None,
                    character_slug: None,
                    cloud_consent_granted: true,
                    ollama_base_url: None,
                },
                Some("sk-ant-multi"),
                Some(&base),
            )
            .await
            .unwrap();
            assert_eq!(anth_multi.reply, "Part 1 Part 2.");
            handle.await.unwrap();

            let (base, handle) = serve_single_mock_http(
                json!({
                    "candidates": [{
                        "content": {
                            "parts": [
                                { "thought": true, "text": "Hidden reasoning" },
                                { "text": "Visible " },
                                { "text": "answer." }
                            ]
                        }
                    }]
                })
                .to_string(),
            )
            .await;
            let gem_multi = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::Gemini,
                    model: String::from("gemini-2.5-flash"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hi"),
                    }],
                    system_prompt: None,
                    character_slug: None,
                    cloud_consent_granted: true,
                    ollama_base_url: None,
                },
                Some("gm-multi"),
                Some(&base),
            )
            .await
            .unwrap();
            assert_eq!(gem_multi.reply, "Visible answer.");
            handle.await.unwrap();

            // 6. Non-2xx upstream error snippets redact leaked API keys
            let (base, handle) = serve_single_mock_http_with_status(
                "401 Unauthorized",
                String::from(r#"{"error":"Invalid key sk-secret-leak-999 rejected"}"#),
            )
            .await;
            let err = run_desk_chat_with_base(
                &client,
                &DeskChatRequest {
                    provider: DeskProvider::OpenAi,
                    model: String::from("gpt-5-mini"),
                    messages: vec![DeskMessage {
                        role: DeskRole::User,
                        content: String::from("Hi"),
                    }],
                    system_prompt: None,
                    character_slug: None,
                    cloud_consent_granted: true,
                    ollama_base_url: None,
                },
                Some("sk-secret-leak-999"),
                Some(&base),
            )
            .await
            .unwrap_err();
            assert!(!err.contains("sk-secret-leak-999"));
            assert!(err.contains("[redacted]"));
            handle.await.unwrap();
        });
    }
}
