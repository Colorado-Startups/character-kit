//! Public-HTTPS verification, private/loopback IP blocking, and pinned-DNS bounded HTTP fetch.
//!
//! Protects native desktop audit fetches against SSRF: blocks non-HTTPS schemes, embedded userinfo,
//! internal hostnames, private/CGNAT/ULA/link-local/loopback IPs, DNS rebinding, and redirects.

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};

use serde::Serialize;
use url::{Host, Url};

/// Maximum response body bytes buffered by [`fetch_verified_https`] (256 KiB).
pub const DEFAULT_MAX_BYTES: usize = 256 * 1024;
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
            let compat_ip = Ipv4Addr::new(
                (s[6] >> 8) as u8,
                s[6] as u8,
                (s[7] >> 8) as u8,
                s[7] as u8,
            );
            let nat64 = (s[..6] == [0x0064, 0xff9b, 0, 0, 0, 0])
                || (s[..3] == [0x0064, 0xff9b, 0x0001]);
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
    let mut builder = reqwest::Client::builder()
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
}
