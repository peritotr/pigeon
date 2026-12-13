//! Desktop mock server: a small HTTP/1.1 listener on 127.0.0.1. Each request is handed to the
//! frontend (event `mock://request`), which matches it against the collection's example responses
//! with the same code the CLI uses, and answers through `mock_respond`.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};

const MAX_HEAD_BYTES: usize = 32 * 1024;
const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a request waits for the frontend to answer.
const REPLY_TIMEOUT: Duration = Duration::from_secs(10);

pub const MOCK_EVENT: &str = "mock://request";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MockRequestEvent {
    pub id: u64,
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
}

#[derive(Debug, Deserialize)]
pub struct MockReply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

#[derive(Debug, PartialEq)]
pub struct ParsedHead {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub content_length: usize,
    pub chunked: bool,
}

/// Request line and headers of an HTTP/1.x request head (without the blank line).
pub fn parse_head(head: &str) -> Option<ParsedHead> {
    let mut lines = head.split("\r\n");
    let mut parts = lines.next()?.split(' ');
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let version = parts.next()?;
    if method.is_empty() || !method.bytes().all(|b| b.is_ascii_uppercase()) || !target.starts_with('/') || !version.starts_with("HTTP/1.") {
        return None;
    }
    let mut headers = Vec::new();
    let mut content_length = 0usize;
    let mut chunked = false;
    for line in lines.filter(|l| !l.is_empty()) {
        let (name, value) = line.split_once(':')?;
        let (name, value) = (name.trim().to_string(), value.trim().to_string());
        if name.eq_ignore_ascii_case("content-length") {
            content_length = value.parse().ok()?;
        } else if name.eq_ignore_ascii_case("transfer-encoding") && value.to_ascii_lowercase().contains("chunked") {
            chunked = true;
        }
        headers.push((name, value));
    }
    Some(ParsedHead { method, target, headers, content_length, chunked })
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "",
    }
}

/// Serialises a reply; header names/values are stripped of CR/LF so a reply cannot split the response.
pub fn render_response(reply: &MockReply, head_only: bool) -> Vec<u8> {
    let status = if (100..=599).contains(&reply.status) { reply.status } else { 500 };
    let clean = |s: &str| s.replace(['\r', '\n'], " ");
    let mut out = format!("HTTP/1.1 {status} {}\r\n", reason(status));
    for (name, value) in &reply.headers {
        let lower = name.to_ascii_lowercase();
        if name.trim().is_empty() || ["content-length", "connection", "transfer-encoding", "keep-alive"].contains(&lower.as_str()) {
            continue;
        }
        out.push_str(&format!("{}: {}\r\n", clean(name.trim()), clean(value)));
    }
    let body_len = if status == 204 || status == 304 { 0 } else { reply.body.len() };
    if status != 204 && status != 304 {
        out.push_str(&format!("Content-Length: {body_len}\r\n"));
    }
    out.push_str("Connection: close\r\n\r\n");
    let mut bytes = out.into_bytes();
    if !head_only && body_len > 0 {
        bytes.extend_from_slice(reply.body.as_bytes());
    }
    bytes
}

fn plain(status: u16, message: &str) -> MockReply {
    MockReply { status, headers: vec![("Content-Type".into(), "text/plain; charset=utf-8".into())], body: format!("{message}\n") }
}

/// Hands a request to whoever answers it (the frontend in the app, a stub in tests).
pub trait Dispatch: Send + Sync + 'static {
    fn dispatch(&self, request: MockRequestEvent) -> Option<oneshot::Receiver<MockReply>>;
}

async fn read_request(stream: &mut TcpStream) -> Result<ParsedHead, MockReply> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > MAX_HEAD_BYTES {
            return Err(plain(431, "Request headers are too large"));
        }
        match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => return Err(plain(400, "Incomplete request")),
            Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let head = parse_head(&String::from_utf8_lossy(&buf[..head_end])).ok_or_else(|| plain(400, "Malformed request"))?;
    if head.chunked {
        return Err(plain(411, "Chunked request bodies are not supported; send Content-Length"));
    }
    if head.content_length > MAX_BODY_BYTES {
        return Err(plain(413, "Request body is too large"));
    }
    // The body is read and discarded: examples are chosen by method, path and headers.
    let mut remaining = head.content_length.saturating_sub(buf.len() - head_end - 4);
    while remaining > 0 {
        match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => return Err(plain(400, "Incomplete request body")),
            Ok(Ok(n)) => remaining = remaining.saturating_sub(n),
        }
    }
    Ok(head)
}

async fn serve_connection(mut stream: TcpStream, id: u64, dispatcher: Arc<dyn Dispatch>) {
    let (reply, head_only) = match read_request(&mut stream).await {
        Err(reply) => (reply, false),
        Ok(head) => {
            let head_only = head.method == "HEAD";
            let event = MockRequestEvent { id, method: head.method, path: head.target, headers: head.headers };
            let reply = match dispatcher.dispatch(event) {
                None => plain(503, "The mock server is stopping"),
                Some(rx) => match tokio::time::timeout(REPLY_TIMEOUT, rx).await {
                    Ok(Ok(reply)) => reply,
                    Ok(Err(_)) => plain(503, "The mock server stopped"),
                    Err(_) => plain(504, "Pigeon did not answer in time"),
                },
            };
            (reply, head_only)
        }
    };
    // The client may already have gone away; nothing to do about it.
    let _ = stream.write_all(&render_response(&reply, head_only)).await;
    let _ = stream.shutdown().await;
}

/// Accepts connections until `cancel` fires.
pub async fn accept_loop(listener: TcpListener, cancel: CancellationToken, dispatcher: Arc<dyn Dispatch>, next_id: Arc<AtomicU64>) {
    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let id = next_id.fetch_add(1, Ordering::Relaxed);
                tauri::async_runtime::spawn(serve_connection(stream, id, dispatcher.clone()));
            }
        }
    }
}

type Waiters = Arc<Mutex<HashMap<u64, oneshot::Sender<MockReply>>>>;

/// Production dispatcher: emits the request to the webview and waits for `mock_respond`.
struct FrontendDispatch {
    app: AppHandle,
    waiters: Waiters,
}

impl Dispatch for FrontendDispatch {
    fn dispatch(&self, request: MockRequestEvent) -> Option<oneshot::Receiver<MockReply>> {
        let (tx, rx) = oneshot::channel();
        let id = request.id;
        self.waiters.lock().ok()?.insert(id, tx);
        if self.app.emit(MOCK_EVENT, request).is_err() {
            if let Ok(mut w) = self.waiters.lock() {
                w.remove(&id);
            }
            return None;
        }
        Some(rx)
    }
}

struct Running {
    port: u16,
    cancel: CancellationToken,
}

#[derive(Default)]
pub struct MockServerState {
    running: Mutex<Option<Running>>,
    waiters: Waiters,
    next_id: Arc<AtomicU64>,
}

impl MockServerState {
    fn running(&self) -> AppResult<std::sync::MutexGuard<'_, Option<Running>>> {
        self.running.lock().map_err(|_| AppError::Internal("Mock server state is unavailable".into()))
    }
}

/// Starts listening on 127.0.0.1:`port` (0 = any free port) and returns the port.
#[tauri::command]
pub async fn mock_start(app: AppHandle, state: State<'_, MockServerState>, port: u16) -> AppResult<u16> {
    if let Some(r) = state.running()?.as_ref() {
        return Err(AppError::InvalidRequest(format!("The mock server is already running on port {}", r.port)));
    }
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            AppError::InvalidRequest(format!("Port {port} is already in use; choose another port"))
        } else {
            AppError::Internal(format!("Cannot open port {port}: {e}"))
        }
    })?;
    let bound = listener.local_addr().map_err(|e| AppError::Internal(e.to_string()))?.port();
    let cancel = CancellationToken::new();
    {
        let mut running = state.running()?;
        if running.is_some() {
            return Err(AppError::InvalidRequest("The mock server is already running".into()));
        }
        *running = Some(Running { port: bound, cancel: cancel.clone() });
    }
    let dispatcher: Arc<dyn Dispatch> = Arc::new(FrontendDispatch { app, waiters: state.waiters.clone() });
    tauri::async_runtime::spawn(accept_loop(listener, cancel, dispatcher, state.next_id.clone()));
    Ok(bound)
}

#[tauri::command]
pub async fn mock_stop(state: State<'_, MockServerState>) -> AppResult<()> {
    if let Some(r) = state.running()?.take() {
        r.cancel.cancel();
    }
    // Requests still waiting get a 503.
    if let Ok(mut w) = state.waiters.lock() {
        w.clear();
    }
    Ok(())
}

#[tauri::command]
pub async fn mock_status(state: State<'_, MockServerState>) -> AppResult<Option<u16>> {
    Ok(state.running()?.as_ref().map(|r| r.port))
}

#[tauri::command]
pub async fn mock_respond(state: State<'_, MockServerState>, id: u64, reply: MockReply) -> AppResult<()> {
    let sender = state.waiters.lock().map_err(|_| AppError::Internal("Mock server state is unavailable".into()))?.remove(&id);
    if let Some(tx) = sender {
        // The connection may have timed out meanwhile.
        let _ = tx.send(reply);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_heads() {
        let h = parse_head("POST /pets?x=1 HTTP/1.1\r\nHost: localhost\r\nContent-Length: 12\r\nX-Mock-Response-Code: 404").unwrap();
        assert_eq!(h.method, "POST");
        assert_eq!(h.target, "/pets?x=1");
        assert_eq!(h.content_length, 12);
        assert!(!h.chunked);
        assert_eq!(h.headers[2], ("X-Mock-Response-Code".to_string(), "404".to_string()));
        assert!(parse_head("GET /a HTTP/1.1\r\nTransfer-Encoding: chunked").unwrap().chunked);
        assert_eq!(parse_head("GET http://evil/ HTTP/1.1"), None);
        assert_eq!(parse_head("get / HTTP/1.1"), None);
        assert_eq!(parse_head("GET / SPDY/3"), None);
        assert_eq!(parse_head("GET / HTTP/1.1\r\nbroken header"), None);
        assert_eq!(parse_head("GET / HTTP/1.1\r\nContent-Length: lots"), None);
    }

    #[test]
    fn renders_responses_without_header_injection() {
        let reply = MockReply {
            status: 201,
            headers: vec![("X-A".into(), "1\r\nSet-Cookie: evil=1".into()), ("Content-Length".into(), "999".into()), ("Content-Type".into(), "application/json".into())],
            body: "{\"ok\":true}".into(),
        };
        let text = String::from_utf8(render_response(&reply, false)).unwrap();
        assert!(text.starts_with("HTTP/1.1 201 Created\r\n"));
        assert!(text.contains("X-A: 1  Set-Cookie: evil=1\r\n"));
        assert!(!text.contains("999"));
        assert!(text.ends_with("Content-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}"));
        let head = String::from_utf8(render_response(&reply, true)).unwrap();
        assert!(head.ends_with("Content-Length: 11\r\nConnection: close\r\n\r\n"));
        let empty = String::from_utf8(render_response(&MockReply { status: 204, headers: vec![], body: "x".into() }, false)).unwrap();
        assert_eq!(empty, "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        assert!(String::from_utf8(render_response(&MockReply { status: 42, headers: vec![], body: String::new() }, false)).unwrap().starts_with("HTTP/1.1 500"));
    }

    /// Answers every request with its method and path, or never (to test the timeout path).
    struct Echo {
        answer: bool,
    }
    impl Dispatch for Echo {
        fn dispatch(&self, request: MockRequestEvent) -> Option<oneshot::Receiver<MockReply>> {
            let (tx, rx) = oneshot::channel();
            if self.answer {
                let header = request.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("x-test")).map(|(_, v)| v.clone()).unwrap_or_default();
                let _ = tx.send(MockReply { status: 200, headers: vec![("X-Seen".into(), header)], body: format!("{} {}", request.method, request.path) });
                Some(rx)
            } else {
                None
            }
        }
    }

    async fn roundtrip(port: u16, raw: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(raw.as_bytes()).await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    #[tokio::test]
    async fn serves_requests_through_the_dispatcher() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancel = CancellationToken::new();
        tokio::spawn(accept_loop(listener, cancel.clone(), Arc::new(Echo { answer: true }), Arc::new(AtomicU64::new(1))));

        let res = roundtrip(port, "POST /pets?a=1 HTTP/1.1\r\nHost: x\r\nX-Test: hi\r\nContent-Length: 5\r\n\r\nhello").await;
        assert!(res.starts_with("HTTP/1.1 200 OK\r\n"), "{res}");
        assert!(res.contains("X-Seen: hi\r\n"));
        assert!(res.ends_with("POST /pets?a=1"));

        let head = roundtrip(port, "HEAD /x HTTP/1.1\r\nHost: x\r\n\r\n").await;
        assert!(head.ends_with("Content-Length: 7\r\nConnection: close\r\n\r\n"), "{head}");

        assert!(roundtrip(port, "GET /x HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n").await.starts_with("HTTP/1.1 411"));
        assert!(roundtrip(port, "NONSENSE\r\n\r\n").await.starts_with("HTTP/1.1 400"));
        cancel.cancel();
    }

    #[tokio::test]
    async fn reports_when_nobody_answers() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancel = CancellationToken::new();
        tokio::spawn(accept_loop(listener, cancel.clone(), Arc::new(Echo { answer: false }), Arc::new(AtomicU64::new(1))));
        assert!(roundtrip(port, "GET / HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 503"));
        cancel.cancel();
    }
}
