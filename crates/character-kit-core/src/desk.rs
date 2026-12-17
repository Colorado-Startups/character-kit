//! Direct Character Desk LLM router for local Ollama and non-PRC BYOK providers.
//!
//! Enforces Apple Guideline 5.1.2(i) explicit consent for remote AI providers, locks endpoints
//! to fixed non-PRC vendor URLs (never arbitrary webview URLs), and reads API keys exclusively
//! from native OS keychain storage without returning keys over IPC.

use std::{fmt, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const DESK_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_MESSAGES: usize = 32;
const MAX_MESSAGE_BYTES: usize = 32 * 1024;
const MAX_MODEL_LEN: usize = 128;

/// Fixed, non-PRC AI providers supported by the built-in Character Desk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeskProvider {
    OllamaLocal,
    Anthropic,
    OpenAi,
    Gemini,
    Xai,
    OpenRouter,
}

impl DeskProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OllamaLocal => "ollama_local",
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
            Self::Xai => "xai",
            Self::OpenRouter => "openrouter",
        }
    }

    pub fn is_remote(self) -> bool {
        !matches!(self, Self::OllamaLocal)
    }
}

/// One chat turn sent to the Character Desk router.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskMessage {
    pub role: String,
    pub content: String,
}

/// Request payload from the desktop web layer to `character_desk_chat`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskRequest {
    pub provider: DeskProvider,
    pub model: String,
    #[serde(default)]
    pub character_slug: Option<String>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    pub messages: Vec<DeskMessage>,
    #[serde(default)]
    pub ai_consent_accepted: bool,
    #[serde(default)]
    pub api_key_secret_name: Option<String>,
}

/// Assistant reply returned back to the desktop Character Desk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskResponse {
    pub provider: String,
    pub model: String,
    pub reply: String,
}

/// Errors returned by the Character Desk router without leaking API keys.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeskError {
    ConsentRequired,
    LockedCharacter(String),
    InvalidRequest(String),
    MissingApiKey(String),
    Upstream(String),
}

impl fmt::Display for DeskError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ConsentRequired => f.write_str(
                "Accept the third-party AI data disclosure before sending prompts to a cloud provider",
            ),
            Self::LockedCharacter(slug) => {
                write!(f, "Unlock {slug} or use Sample Mode first")
            }
            Self::InvalidRequest(msg) | Self::MissingApiKey(msg) | Self::Upstream(msg) => {
                f.write_str(msg)
            }
        }
    }
}

impl std::error::Error for DeskError {}

fn validate_model_name(raw: &str) -> Result<String, DeskError> {
    let clean = raw.trim();
    if clean.is_empty() || clean.len() > MAX_MODEL_LEN {
        return Err(DeskError::InvalidRequest(String::from(
            "Model name must be between 1 and 128 characters",
        )));
    }
    if !clean
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/'))
        || clean.contains("..")
    {
        return Err(DeskError::InvalidRequest(String::from(
            "Model name contains unsupported characters",
        )));
    }
    Ok(clean.to_owned())
}

fn validate_messages(messages: &[DeskMessage]) -> Result<(), DeskError> {
    if messages.is_empty() || messages.len() > MAX_MESSAGES {
        return Err(DeskError::InvalidRequest(format!(
            "messages must contain between 1 and {MAX_MESSAGES} entries"
        )));
    }
    for msg in messages {
        if !matches!(msg.role.as_str(), "system" | "user" | "assistant") {
            return Err(DeskError::InvalidRequest(format!(
                "Unsupported message role: {}",
                msg.role
            )));
        }
        if msg.content.trim().is_empty() || msg.content.len() > MAX_MESSAGE_BYTES {
            return Err(DeskError::InvalidRequest(String::from(
                "Each message must be non-empty and within 32 KiB",
            )));
        }
    }
    Ok(())
}

/// Builds the fixed endpoint URL (with optional Ollama base override for mock tests).
pub fn endpoint_for_provider(
    provider: DeskProvider,
    model: &str,
    ollama_base: Option<&str>,
) -> Result<String, DeskError> {
    let clean_model = validate_model_name(model)?;
    Ok(match provider {
        DeskProvider::OllamaLocal => {
            let base = ollama_base.unwrap_or("http://127.0.0.1:11434").trim_end_matches('/');
            format!("{base}/api/chat")
        }
        DeskProvider::Anthropic => String::from("https://api.anthropic.com/v1/messages"),
        DeskProvider::OpenAi => String::from("https://api.openai.com/v1/chat/completions"),
        DeskProvider::Gemini => format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent"
        ),
        DeskProvider::Xai => String::from("https://api.x.ai/v1/chat/completions"),
        DeskProvider::OpenRouter => String::from("https://openrouter.ai/api/v1/chat/completions"),
    })
}

fn build_request_body(provider: DeskProvider, model: &str, req: &DeskRequest) -> Value {
    let mut chat_messages: Vec<Value> = Vec::new();
    if let Some(sys) = req.system_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty())
        && !matches!(provider, DeskProvider::Anthropic | DeskProvider::Gemini)
    {
        chat_messages.push(json!({ "role": "system", "content": sys }));
    }
    for msg in &req.messages {
        chat_messages.push(json!({ "role": msg.role, "content": msg.content }));
    }

    match provider {
        DeskProvider::OllamaLocal => json!({
            "model": model,
            "stream": false,
            "messages": chat_messages,
        }),
        DeskProvider::Anthropic => {
            let non_system: Vec<Value> = req
                .messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| json!({ "role": m.role, "content": m.content }))
                .collect();
            let mut obj = json!({
                "model": model,
                "max_tokens": 1024,
                "messages": non_system,
            });
            if let Some(sys) = req.system_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                obj["system"] = Value::String(sys.to_owned());
            }
            obj
        }
        DeskProvider::OpenAi | DeskProvider::Xai | DeskProvider::OpenRouter => json!({
            "model": model,
            "messages": chat_messages,
        }),
        DeskProvider::Gemini => {
            let contents: Vec<Value> = req
                .messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| {
                    let role = if m.role == "assistant" { "model" } else { "user" };
                    json!({
                        "role": role,
                        "parts": [{ "text": m.content }],
                    })
                })
                .collect();
            let mut obj = json!({ "contents": contents });
            if let Some(sys) = req.system_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                obj["systemInstruction"] = json!({
                    "parts": [{ "text": sys }]
                });
            }
            obj
        }
    }
}

fn extract_reply(provider: DeskProvider, body: &Value) -> Result<String, DeskError> {
    let text = match provider {
        DeskProvider::OllamaLocal => body["message"]["content"].as_str(),
        DeskProvider::Anthropic => body["content"]
            .as_array()
            .and_then(|arr| arr.iter().find_map(|item| item["text"].as_str())),
        DeskProvider::OpenAi | DeskProvider::Xai | DeskProvider::OpenRouter => body["choices"]
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(|c| c["message"]["content"].as_str()),
        DeskProvider::Gemini => body["candidates"]
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(|c| c["content"]["parts"].as_array())
            .and_then(|parts| parts.first())
            .and_then(|p| p["text"].as_str()),
    };
    let clean = text.map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| {
        DeskError::Upstream(format!("Empty reply from provider {}", provider.as_str()))
    })?;
    Ok(clean.to_owned())
}

/// Dispatches a validated Character Desk request to local Ollama or a remote BYOK endpoint.
pub async fn send_desk_chat(
    req: &DeskRequest,
    api_key: Option<&str>,
    user_agent: &str,
    ollama_base_override: Option<&str>,
) -> Result<DeskResponse, DeskError> {
    let model = validate_model_name(&req.model)?;
    validate_messages(&req.messages)?;
    if req.provider.is_remote() && !req.ai_consent_accepted {
        return Err(DeskError::ConsentRequired);
    }
    let key = if req.provider.is_remote() {
        let trimmed = api_key.map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| {
            DeskError::MissingApiKey(format!(
                "Add your {} API key in Settings before chatting",
                req.provider.as_str()
            ))
        })?;
        Some(trimmed)
    } else {
        None
    };

    let url = endpoint_for_provider(req.provider, &model, ollama_base_override)?;
    let payload = build_request_body(req.provider, &model, req);
    let client = reqwest::Client::builder()
        .timeout(DESK_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|e| DeskError::Upstream(e.to_string()))?;

    let mut builder = client
        .post(&url)
        .header("user-agent", user_agent)
        .header("content-type", "application/json");

    if let Some(secret) = key {
        match req.provider {
            DeskProvider::Anthropic => {
                builder =
                    builder.header("x-api-key", secret).header("anthropic-version", "2023-06-01");
            }
            DeskProvider::Gemini => {
                builder = builder.header("x-goog-api-key", secret);
            }
            DeskProvider::OpenAi | DeskProvider::Xai | DeskProvider::OpenRouter => {
                builder = builder.bearer_auth(secret);
            }
            DeskProvider::OllamaLocal => {}
        }
    }

    let resp = builder
        .body(payload.to_string())
        .send()
        .await
        .map_err(|e| DeskError::Upstream(format!("Desk request failed: {e}")))?;

    let status = resp.status();
    let text = resp.text().await.map_err(|e| DeskError::Upstream(e.to_string()))?;
    if !status.is_success() {
        return Err(DeskError::Upstream(format!(
            "{} returned HTTP {}",
            req.provider.as_str(),
            status.as_u16()
        )));
    }

    let parsed: Value =
        serde_json::from_str(&text).map_err(|e| DeskError::Upstream(e.to_string()))?;
    let reply = extract_reply(req.provider, &parsed)?;
    Ok(DeskResponse { provider: req.provider.as_str().to_owned(), model, reply })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn enforces_consent_model_validation_and_non_prc_endpoints() {
        assert_eq!(
            endpoint_for_provider(DeskProvider::Anthropic, "claude-sonnet-4-5", None).unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            endpoint_for_provider(DeskProvider::Gemini, "gemini-2.5-flash", None).unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
        );
        assert!(endpoint_for_provider(DeskProvider::Gemini, "../evil", None).is_err());

        let rt = tokio::runtime::Runtime::new().unwrap();
        let req = DeskRequest {
            provider: DeskProvider::Anthropic,
            model: String::from("claude-sonnet-4-5"),
            character_slug: Some(String::from("legallas")),
            system_prompt: None,
            messages: vec![DeskMessage {
                role: String::from("user"),
                content: String::from("Check this NDA"),
            }],
            ai_consent_accepted: false,
            api_key_secret_name: Some(String::from("anthropic-key")),
        };
        assert!(matches!(
            rt.block_on(send_desk_chat(&req, Some("sk-test"), "test-agent", None)),
            Err(DeskError::ConsentRequired)
        ));

        let mut consented = req;
        consented.ai_consent_accepted = true;
        assert!(matches!(
            rt.block_on(send_desk_chat(&consented, None, "test-agent", None)),
            Err(DeskError::MissingApiKey(_))
        ));
    }

    #[tokio::test]
    async fn sends_local_ollama_chat_against_mock_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await.unwrap();
            let body =
                r#"{"message":{"role":"assistant","content":"Ready at my desk in Colympus."}}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
        });

        let req = DeskRequest {
            provider: DeskProvider::OllamaLocal,
            model: String::from("llama3.2"),
            character_slug: Some(String::from("legallas")),
            system_prompt: Some(String::from("You are Legallas.")),
            messages: vec![DeskMessage {
                role: String::from("user"),
                content: String::from("Hello"),
            }],
            ai_consent_accepted: false,
            api_key_secret_name: None,
        };
        let base = format!("http://{addr}");
        let res = send_desk_chat(&req, None, "test-agent", Some(&base)).await.unwrap();
        assert_eq!(res.provider, "ollama_local");
        assert_eq!(res.reply, "Ready at my desk in Colympus.");
        server.await.unwrap();
    }
}
