//! OAuth 2.0 authorization code flow on the desktop: the system browser signs in and redirects
//! to a one-shot loopback listener (RFC 8252 §7.3). The frontend exchanges the code itself.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};

/// How long to wait for the user to finish signing in.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_HEAD_BYTES: usize = 16 * 1024;

const DONE_PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Signed in</title>\
<body style=\"font:14px -apple-system,system-ui,sans-serif;background:#0f1115;color:#e6e6e6;display:grid;place-items:center;height:100vh;margin:0\">\
<p>Sign-in complete. You can close this tab and return to Pigeon.</p>";

struct Pending {
    listener: Option<TcpListener>,
    port: u16,
    cancel: CancellationToken,
}

#[derive(Default)]
pub struct OAuthSessions(Mutex<HashMap<String, Pending>>);

impl OAuthSessions {
    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, HashMap<String, Pending>>> {
        self.0.lock().map_err(|_| AppError::Internal("OAuth session state is unavailable".into()))
    }
}

/// `GET /callback?code=… HTTP/1.1` → `/callback?code=…`. Only GET is accepted.
pub fn parse_request_target(head: &str) -> Option<String> {
    let mut parts = head.lines().next()?.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    target.starts_with('/').then(|| target.to_string())
}

async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk)).await.ok()?.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > MAX_HEAD_BYTES {
            break;
        }
    }
    Some(String::from_utf8_lossy(&buf).into_owned())
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let res = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.len()
    );
    // The browser may already have gone away; nothing to do about it.
    let _ = stream.write_all(res.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Accepts connections until one hits `/callback`; returns the full callback URL.
pub async fn await_callback(listener: &TcpListener, port: u16) -> AppResult<String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|e| AppError::Internal(format!("Loopback listener failed: {e}")))?;
        let Some(target) = read_head(&mut stream).await.as_deref().and_then(parse_request_target) else {
            respond(&mut stream, "400 Bad Request", "Bad request").await;
            continue;
        };
        if target == "/callback" || target.starts_with("/callback?") {
            respond(&mut stream, "200 OK", DONE_PAGE).await;
            return Ok(format!("http://127.0.0.1:{port}{target}"));
        }
        respond(&mut stream, "404 Not Found", "Not found").await;
    }
}

/// Binds a loopback port and returns the redirect URI to put in the authorization URL.
#[tauri::command]
pub async fn oauth_listen(sessions: State<'_, OAuthSessions>, id: String) -> AppResult<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| AppError::Internal(format!("Cannot open a loopback port: {e}")))?;
    let port = listener.local_addr().map_err(|e| AppError::Internal(e.to_string()))?.port();
    sessions.lock()?.insert(id, Pending { listener: Some(listener), port, cancel: CancellationToken::new() });
    Ok(format!("http://127.0.0.1:{port}/callback"))
}

/// Opens `authorize_url` in the system browser and waits for the redirect.
#[tauri::command]
pub async fn oauth_wait(sessions: State<'_, OAuthSessions>, id: String, authorize_url: String) -> AppResult<String> {
    let (listener, port, cancel) = {
        let mut map = sessions.lock()?;
        let pending = map.get_mut(&id).ok_or_else(|| AppError::InvalidRequest("Unknown sign-in session".into()))?;
        let listener = pending.listener.take().ok_or_else(|| AppError::InvalidRequest("Sign-in already in progress".into()))?;
        (listener, pending.port, pending.cancel.clone())
    };
    let result = async {
        let url = reqwest::Url::parse(&authorize_url).map_err(|e| AppError::InvalidRequest(format!("Invalid authorization URL: {e}")))?;
        if url.scheme() != "https" && url.scheme() != "http" {
            return Err(AppError::InvalidRequest("The authorization URL must use http or https".into()));
        }
        open::that_detached(url.as_str()).map_err(|e| AppError::Internal(format!("Cannot open the browser: {e}")))?;
        tokio::select! {
            _ = cancel.cancelled() => Err(AppError::Cancelled),
            r = tokio::time::timeout(SIGN_IN_TIMEOUT, await_callback(&listener, port)) => match r {
                Ok(r) => r,
                Err(_) => Err(AppError::InvalidRequest("Sign-in timed out after 5 minutes".into())),
            },
        }
    }
    .await;
    sessions.lock()?.remove(&id);
    result
}

#[tauri::command]
pub async fn oauth_cancel(sessions: State<'_, OAuthSessions>, id: String) -> AppResult<()> {
    if let Some(p) = sessions.lock()?.remove(&id) {
        p.cancel.cancel();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_get_targets_only() {
        assert_eq!(parse_request_target("GET /callback?code=a&state=b HTTP/1.1\r\nHost: x\r\n\r\n").as_deref(), Some("/callback?code=a&state=b"));
        assert_eq!(parse_request_target("POST /callback HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_request_target("GET http://evil/ HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_request_target(""), None);
    }

    #[tokio::test]
    async fn returns_the_callback_url_and_ignores_other_paths() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = tokio::spawn(async move {
            for path in ["/favicon.ico", "/callback?code=xyz&state=s1"] {
                let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                s.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
                let mut out = String::new();
                s.read_to_string(&mut out).await.unwrap();
                assert!(out.starts_with(if path == "/favicon.ico" { "HTTP/1.1 404" } else { "HTTP/1.1 200" }));
            }
        });
        let url = await_callback(&listener, port).await.unwrap();
        assert_eq!(url, format!("http://127.0.0.1:{port}/callback?code=xyz&state=s1"));
        client.await.unwrap();
    }
}
