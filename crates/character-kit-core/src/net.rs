//! Public-HTTPS verification, private/loopback IP blocking, and pinned-DNS bounded HTTP fetch.
//!
//! Protects native desktop audit fetches against SSRF: blocks non-HTTPS schemes, embedded userinfo,
//! internal hostnames, private/CGNAT/ULA/link-local/loopback IPs, DNS rebinding, and redirects.

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};

use reqwest::{
    Method,
    header::{HeaderMap, HeaderName, HeaderValue},
};
use serde::{Deserialize, Serialize};
use url::{Host, Url};

/// Maximum response body bytes buffered by [`fetch_verified_https`] (256 KiB).
pub const DEFAULT_MAX_BYTES: usize = 256 * 1024;
const MAX_REQUEST_BODY_BYTES: usize = 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a URL check or verified HTTPS fetch was refused or failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum NetError {
    BadUrl(String),
    BlockedTarget(String),
    Dns(String),
    Network(String),
}

impl fmt::Display for NetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadUrl(msg) | Self::BlockedTarget(msg) | Self::Dns(msg) | Self::Network(msg) => {
                f.write_str(msg)
            }
        }
    }
}

impl std::error::Error for NetError {}

/// Bounded summary of a verified public HTTPS fetch returned to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditFetchResult {
    pub status: u16,
    pub has_csp_headers: bool,
    pub body_bytes: usize,
    pub body_prefix: String,
}

/// Fixed build-time host allowlist enforced by [`http_request_allowed`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostAllowlist {
    hosts: Vec<String>,
}

impl HostAllowlist {
    /// Normalizes allowed HTTPS hostnames (lowercase, stripped trailing dots).
    pub fn new<I, S>(hosts: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let normalized = hosts
            .into_iter()
            .filter_map(|raw| {
                let clean = raw.as_ref().trim().trim_end_matches('.').to_ascii_lowercase();
                (!clean.is_empty()).then_some(clean)
            })
            .collect();
        Self { hosts: normalized }
    }

    /// Returns `true` when `url`'s normalized host matches an allowlisted hostname.
    pub fn is_allowed(&self, url: &Url) -> bool {
        let Some(host) = url.host_str() else {
            return false;
        };
        let clean = host.trim_end_matches('.').to_ascii_lowercase();
        self.hosts.iter().any(|allowed| allowed == &clean)
    }
}

/// Sanitized HTTPS request forwarded from the web layer through [`http_request_allowed`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpBridgeRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
}

/// Response returned by [`http_request_allowed`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpBridgeResponse {
    pub status: u16,
    pub body: String,
}

fn is_blocked_ipv4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    o[0] == 0
        || o[0] >= 240
        || v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_unspecified()
        || v4.is_broadcast()
        || v4.is_multicast()
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || (o[0] == 192 && o[1] == 0 && o[2] == 2)
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        || (o[0] == 198 && o[1] == 51 && o[2] == 100)
        || (o[0] == 203 && o[1] == 0 && o[2] == 113)
}

/// Returns `true` for loopback, private, link-local, unspecified, multicast, CGNAT, and ULA IPs.
pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            let v4_compat = s[..6] == [0, 0, 0, 0, 0, 0] && !(s[6] == 0 && s[7] <= 1);
            let compat_ip =
                Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8);
            let nat64 =
                (s[..6] == [0x0064, 0xff9b, 0, 0, 0, 0]) || (s[..3] == [0x0064, 0xff9b, 0x0001]);
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || ((s[0] & 0xfe00) == 0xfc00)
                || ((s[0] & 0xffc0) == 0xfe80)
                || ((s[0] & 0xffc0) == 0xfec0)
                || (s[0] == 0x2001 && s[1] == 0x0db8)
                || nat64
                || (v4_compat && is_blocked_ipv4(compat_ip))
                || v6.to_ipv4_mapped().is_some_and(is_blocked_ipv4)
        }
    }
}

/// Validates that `raw` is a public `https://` URL with no credentials or local/private host.
pub fn validate_public_https_url(raw: &str) -> Result<Url, NetError> {
    let parsed =
        Url::parse(raw.trim()).map_err(|_| NetError::BadUrl(String::from("Invalid HTTPS URL")))?;
    if parsed.scheme() != "https" {
        return Err(NetError::BadUrl(String::from("Only https:// URLs are allowed")));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(NetError::BadUrl(String::from("URL credentials are not allowed")));
    }
    match parsed.host() {
        Some(Host::Domain(domain)) => {
            let host = domain.to_ascii_lowercase();
            let trimmed = host.trim_end_matches('.');
            if trimmed.is_empty()
                || trimmed == "localhost"
                || trimmed.ends_with(".localhost")
                || trimmed.ends_with(".local")
                || trimmed.ends_with(".internal")
            {
                return Err(NetError::BlockedTarget(String::from(
                    "Private or loopback hosts are blocked",
                )));
            }
        }
        Some(Host::Ipv4(v4)) => {
            if is_blocked_ip(IpAddr::V4(v4)) {
                return Err(NetError::BlockedTarget(String::from(
                    "Private or loopback IP targets are blocked",
                )));
            }
        }
        Some(Host::Ipv6(v6)) => {
            if is_blocked_ip(IpAddr::V6(v6)) {
                return Err(NetError::BlockedTarget(String::from(
                    "Private or loopback IP targets are blocked",
                )));
            }
        }
        None => return Err(NetError::BadUrl(String::from("Missing URL host"))),
    }
    Ok(parsed)
}

async fn build_pinned_client(parsed: &Url) -> Result<reqwest::Client, NetError> {
    let port = parsed.port_or_known_default().unwrap_or(443);
    // Never honor HTTP(S)_PROXY env vars: an HTTPS proxy bypasses resolve_to_addrs IP pinning.
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .timeout(FETCH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none());
    match parsed.host() {
        Some(Host::Domain(domain)) => {
            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((domain, port))
                .await
                .map_err(|_| NetError::Dns(String::from("DNS lookup failed")))?
                .collect();
            if resolved.is_empty() || resolved.iter().any(|addr| is_blocked_ip(addr.ip())) {
                return Err(NetError::BlockedTarget(String::from(
                    "Resolved IP is private or blocked",
                )));
            }
            builder = builder.resolve_to_addrs(domain, &resolved);
        }
        Some(Host::Ipv4(v4)) if !is_blocked_ip(IpAddr::V4(v4)) => {}
        Some(Host::Ipv6(v6)) if !is_blocked_ip(IpAddr::V6(v6)) => {}
        _ => return Err(NetError::BlockedTarget(String::from("Private or invalid host blocked"))),
    }
    builder.build().map_err(|e| NetError::Network(e.to_string()))
}

async fn fetch_with_client(
    client: &reqwest::Client,
    parsed: Url,
    user_agent: &str,
    max_bytes: usize,
) -> Result<AuditFetchResult, NetError> {
    let cap = if max_bytes == 0 { DEFAULT_MAX_BYTES } else { max_bytes.min(DEFAULT_MAX_BYTES) };
    let mut resp = client
        .get(parsed)
        .header("user-agent", user_agent)
        .send()
        .await
        .map_err(|e| NetError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    let has_csp_headers = resp.headers().contains_key("content-security-policy");
    let mut buf = Vec::new();
    while let Some(chunk) =
        resp.chunk().await.map_err(|e| NetError::Network(e.without_url().to_string()))?
    {
        let take = cap.saturating_sub(buf.len()).min(chunk.len());
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= cap {
            break;
        }
    }
    let body_bytes = buf.len();
    let body_prefix = String::from_utf8_lossy(&buf).into_owned();
    Ok(AuditFetchResult { status, has_csp_headers, body_bytes, body_prefix })
}

/// Fetches a verified public HTTPS target with DNS pinning, zero redirects, and capped body read.
pub async fn fetch_verified_https(
    parsed: Url,
    user_agent: &str,
    max_bytes: usize,
) -> Result<AuditFetchResult, NetError> {
    let checked = validate_public_https_url(parsed.as_str())?;
    let client = build_pinned_client(&checked).await?;
    fetch_with_client(&client, checked, user_agent, max_bytes).await
}

fn validate_bridge_method(raw: &str) -> Result<Method, NetError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        "HEAD" => Ok(Method::HEAD),
        _ => Err(NetError::BadUrl(String::from("Unsupported HTTP method"))),
    }
}

fn validate_bridge_headers(raw_headers: &[(String, String)]) -> Result<HeaderMap, NetError> {
    let mut map = HeaderMap::new();
    for (name, value) in raw_headers {
        let clean_name = name.trim();
        if clean_name.is_empty()
            || clean_name.chars().any(char::is_control)
            || value.chars().any(char::is_control)
        {
            return Err(NetError::BadUrl(String::from("Invalid HTTP header name or value")));
        }
        if matches!(
            clean_name.to_ascii_lowercase().as_str(),
            "host" | "content-length" | "transfer-encoding" | "connection" | "user-agent"
        ) {
            return Err(NetError::BlockedTarget(format!(
                "Protected header cannot be overridden: {clean_name}"
            )));
        }
        let header_name = HeaderName::from_bytes(clean_name.as_bytes())
            .map_err(|_| NetError::BadUrl(String::from("Malformed HTTP header name")))?;
        let header_val = HeaderValue::from_str(value)
            .map_err(|_| NetError::BadUrl(String::from("Malformed HTTP header value")))?;
        map.append(header_name, header_val);
    }
    Ok(map)
}

async fn send_bridge_with_client(
    client: &reqwest::Client,
    method: Method,
    parsed: Url,
    headers: HeaderMap,
    body: Option<&str>,
    user_agent: &str,
    max_bytes: usize,
) -> Result<HttpBridgeResponse, NetError> {
    if let Some(payload) = body
        && payload.len() > MAX_REQUEST_BODY_BYTES
    {
        return Err(NetError::BadUrl(String::from("HTTP request body exceeds size limit")));
    }
    let cap = if max_bytes == 0 { DEFAULT_MAX_BYTES } else { max_bytes.min(DEFAULT_MAX_BYTES) };
    let mut builder =
        client.request(method, parsed).headers(headers).header("user-agent", user_agent);
    if let Some(payload) = body {
        builder = builder.body(payload.to_owned());
    }
    let mut resp =
        builder.send().await.map_err(|e| NetError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    let mut buf = Vec::new();
    while let Some(chunk) =
        resp.chunk().await.map_err(|e| NetError::Network(e.without_url().to_string()))?
    {
        let take = cap.saturating_sub(buf.len()).min(chunk.len());
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= cap {
            break;
        }
    }
    Ok(HttpBridgeResponse { status, body: String::from_utf8_lossy(&buf).into_owned() })
}

/// Forwards a public HTTPS request only when its host matches the build-time [`HostAllowlist`].
pub async fn http_request_allowed(
    allowlist: &HostAllowlist,
    req: &HttpBridgeRequest,
    user_agent: &str,
    max_bytes: usize,
) -> Result<HttpBridgeResponse, NetError> {
    let method = validate_bridge_method(&req.method)?;
    let checked = validate_public_https_url(&req.url)?;
    if !allowlist.is_allowed(&checked) {
        return Err(NetError::BlockedTarget(String::from(
            "Host is not in the build-time allowlist",
        )));
    }
    let headers = validate_bridge_headers(&req.headers)?;
    let client = build_pinned_client(&checked).await?;
    send_bridge_with_client(
        &client,
        method,
        checked,
        headers,
        req.body.as_deref(),
        user_agent,
        max_bytes,
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::future::Future;

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    #[test]
    fn ssrf_guard_blocks_private_loopback_userinfo_and_non_https() {
        assert!(validate_public_https_url("https://example.org/llms.txt").is_ok());
        assert!(validate_public_https_url("https://[2606:4700:4700::1111]/").is_ok());

        for bad in [
            "http://example.org",
            "https://user:pass@example.org/x",
            "https://localhost/mcp",
            "https://localhost./mcp",
            "https://app.localhost/",
            "https://foo.local./x",
            "https://metadata.google.internal./computeMetadata/v1",
            "https://0.1.2.3/",
            "https://127.0.0.1/mcp",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.1/",
            "https://192.168.1.1/",
            "https://192.0.2.1/",
            "https://198.18.0.1/",
            "https://203.0.113.1/",
            "https://240.0.0.1/",
            "https://[::1]/",
            "https://[::ffff:127.0.0.1]/",
            "https://[::127.0.0.1]/",
            "https://[64:ff9b::1]/",
            "https://[fc00::1]/",
            "https://[fec0::1]/",
            "https://[2001:db8::1]/",
        ] {
            assert!(validate_public_https_url(bad).is_err(), "{bad} should be blocked");
        }

        assert!(is_blocked_ip("100.64.0.1".parse().unwrap()));
        assert!(is_blocked_ip("0.5.5.5".parse().unwrap()));
        assert!(!is_blocked_ip("1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn fetch_verified_https_enforces_guard_and_streaming_helper_caps_body() {
        run(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                for idx in 0..2 {
                    let (mut sock, _) = listener.accept().await.unwrap();
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    let resp = if idx == 0 {
                        let body = "A".repeat(512);
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Security-Policy: default-src 'self'\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        )
                    } else {
                        String::from(
                            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/secret\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        )
                    };
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            });

            let local_client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();

            let url_ok = Url::parse(&format!("http://127.0.0.1:{port}/health")).unwrap();
            let res =
                fetch_with_client(&local_client, url_ok, "test-agent/1.0", 128).await.unwrap();
            assert_eq!(res.status, 200);
            assert!(res.has_csp_headers);
            assert_eq!(res.body_bytes, 128);
            assert_eq!(res.body_prefix.len(), 128);

            let url_redir = Url::parse(&format!("http://127.0.0.1:{port}/redir")).unwrap();
            let redir =
                fetch_with_client(&local_client, url_redir, "test-agent/1.0", 128).await.unwrap();
            assert_eq!(redir.status, 302);
            assert!(!redir.has_csp_headers);

            let local_blocked = Url::parse(&format!("https://127.0.0.1:{port}/blocked")).unwrap();
            let err = fetch_verified_https(local_blocked, "test-agent/1.0", 128).await.unwrap_err();
            assert!(matches!(err, NetError::BlockedTarget(_)));
        });
    }

    #[test]
    fn host_allowlist_and_bridge_guards_enforce_hosts_methods_and_headers() {
        run(async {
            let allowlist = HostAllowlist::new(["Api.Example.ORG."]);
            assert!(allowlist.is_allowed(&Url::parse("https://api.example.org/v1").unwrap()));
            assert!(!allowlist.is_allowed(&Url::parse("https://other.example.org/v1").unwrap()));

            let disallowed = HttpBridgeRequest {
                method: String::from("GET"),
                url: String::from("https://other.example.org/v1"),
                headers: vec![],
                body: None,
            };
            assert!(matches!(
                http_request_allowed(&allowlist, &disallowed, "ua/1", 1024).await,
                Err(NetError::BlockedTarget(_))
            ));

            let bad_method = HttpBridgeRequest {
                method: String::from("TRACE"),
                url: String::from("https://api.example.org/v1"),
                headers: vec![],
                body: None,
            };
            assert!(matches!(
                http_request_allowed(&allowlist, &bad_method, "ua/1", 1024).await,
                Err(NetError::BadUrl(_))
            ));

            let bad_host_hdr = HttpBridgeRequest {
                method: String::from("POST"),
                url: String::from("https://api.example.org/v1"),
                headers: vec![(String::from("Host"), String::from("evil.org"))],
                body: Some(String::from("{}")),
            };
            assert!(matches!(
                http_request_allowed(&allowlist, &bad_host_hdr, "ua/1", 1024).await,
                Err(NetError::BlockedTarget(_))
            ));

            let crlf_hdr = HttpBridgeRequest {
                method: String::from("GET"),
                url: String::from("https://api.example.org/v1"),
                headers: vec![(String::from("X-Test"), String::from("a\r\nb"))],
                body: None,
            };
            assert!(matches!(
                http_request_allowed(&allowlist, &crlf_hdr, "ua/1", 1024).await,
                Err(NetError::BadUrl(_))
            ));

            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = sock.read(&mut buf).await;
                let resp =
                    "HTTP/1.1 201 Created\r\nContent-Length: 7\r\nConnection: close\r\n\r\ncreated";
                let _ = sock.write_all(resp.as_bytes()).await;
            });
            let local_client = reqwest::Client::new();
            let headers = validate_bridge_headers(&[(
                String::from("content-type"),
                String::from("application/json"),
            )])
            .unwrap();
            let ok = send_bridge_with_client(
                &local_client,
                Method::POST,
                Url::parse(&format!("http://127.0.0.1:{port}/items")).unwrap(),
                headers,
                Some(r#"{"ok":true}"#),
                "ua/1",
                1024,
            )
            .await
            .unwrap();
            assert_eq!(ok.status, 201);
            assert_eq!(ok.body, "created");
        });
    }

    #[test]
    fn pinned_client_builds_with_no_proxy_and_rejects_private_host() {
        run(async {
            let public = validate_public_https_url("https://example.com/").unwrap();
            assert!(public.host_str() == Some("example.com"));
            assert!(matches!(
                validate_public_https_url("https://127.0.0.1/"),
                Err(NetError::BlockedTarget(_))
            ));
            let ip_url = Url::parse("https://93.184.216.34/").unwrap();
            assert!(build_pinned_client(&ip_url).await.is_ok());
        });
    }
}
