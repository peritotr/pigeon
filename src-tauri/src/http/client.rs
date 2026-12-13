use std::collections::HashMap;
use std::error::Error as _;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use reqwest::{redirect, Client, Method, Url};
use tokio_util::sync::CancellationToken;

use super::types::{HeaderEntry, HttpRequestPayload, HttpResponsePayload, MultipartPart, StreamEvent, TlsOptions};
use crate::error::{AppError, AppResult, NetworkCode};

pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_REDIRECTS: usize = 10;
/// Headers reqwest computes itself.
const STRIPPED_HEADERS: [&str; 5] = ["host", "content-length", "connection", "transfer-encoding", "keep-alive"];
/// Largest single file part read from disk / decoded.
const MAX_PART_BYTES: u64 = 100 * 1024 * 1024;

/// PEM files larger than this are not certificates.
const MAX_PEM_BYTES: u64 = 1024 * 1024;

/// reqwest-based request engine. Clients are cached per (follow_redirects, verify_ssl, TLS files);
/// the TLS part of the key includes each file's size and modification time, so edited files apply.
#[derive(Default)]
pub struct HttpEngine {
    clients: Mutex<HashMap<(bool, bool, String), Client>>,
}

fn read_pem(path: &str, what: &str) -> AppResult<Vec<u8>> {
    let meta = std::fs::metadata(path).map_err(|e| AppError::InvalidRequest(format!("{what} {path}: {e}")))?;
    if !meta.is_file() || meta.len() > MAX_PEM_BYTES {
        return Err(AppError::InvalidRequest(format!("{what} {path} is not a PEM file")));
    }
    std::fs::read(path).map_err(|e| AppError::InvalidRequest(format!("{what} {path}: {e}")))
}

/// Cache key part for the TLS files: paths plus size/mtime (empty without TLS options).
fn tls_key(tls: Option<&TlsOptions>) -> String {
    let Some(tls) = tls else { return String::new() };
    let stamp = |p: &str| {
        std::fs::metadata(p)
            .map(|m| format!("{}:{}:{:?}", p, m.len(), m.modified().ok()))
            .unwrap_or_else(|_| format!("{p}:missing"))
    };
    let mut parts: Vec<String> = tls.ca_files.iter().map(|p| format!("ca={}", stamp(p))).collect();
    if let Some(c) = &tls.client_cert {
        parts.push(format!("cert={}", stamp(&c.cert_file)));
        parts.push(format!("key={}", stamp(&c.key_file)));
    }
    parts.join("|")
}

/// Adds CA roots and the client identity to a client builder.
pub fn apply_tls(mut builder: reqwest::ClientBuilder, tls: &TlsOptions) -> AppResult<reqwest::ClientBuilder> {
    for path in &tls.ca_files {
        let pem = read_pem(path, "CA certificate")?;
        let certs = reqwest::Certificate::from_pem_bundle(&pem).map_err(|e| AppError::InvalidRequest(format!("CA certificate {path}: {e}")))?;
        if certs.is_empty() {
            return Err(AppError::InvalidRequest(format!("CA certificate {path}: no certificates found")));
        }
        builder = builder.tls_certs_merge(certs);
    }
    if let Some(c) = &tls.client_cert {
        let mut pem = read_pem(&c.cert_file, "Client certificate")?;
        pem.push(b'\n');
        if c.key_file != c.cert_file {
            pem.extend(read_pem(&c.key_file, "Client key")?);
        }
        let identity = reqwest::Identity::from_pem(&pem).map_err(|e| {
            AppError::InvalidRequest(format!(
                "Client certificate {}: {e} (PEM certificate and an unencrypted PKCS#8, PKCS#1 or SEC1 key are required)",
                c.cert_file
            ))
        })?;
        builder = builder.identity(identity);
    }
    Ok(builder)
}

impl HttpEngine {
    fn client(&self, follow_redirects: bool, verify_ssl: bool, tls: Option<&TlsOptions>) -> AppResult<Client> {
        let key = (follow_redirects, verify_ssl, tls_key(tls));
        let mut clients = self.clients.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(c) = clients.get(&key) {
            return Ok(c.clone());
        }
        let policy = if follow_redirects { redirect::Policy::limited(MAX_REDIRECTS) } else { redirect::Policy::none() };
        let mut builder = Client::builder()
            .redirect(policy)
            .tls_danger_accept_invalid_certs(!verify_ssl)
            .user_agent(concat!("pigeon/", env!("CARGO_PKG_VERSION")));
        if let Some(tls) = tls {
            builder = apply_tls(builder, tls)?;
        }
        let client = builder.build().map_err(|e| AppError::InvalidRequest(format!("Could not create HTTP client: {e}")))?;
        // Old entries for the same files (before they changed) are no longer useful.
        if !key.2.is_empty() && clients.len() > 32 {
            clients.retain(|k, _| k.2.is_empty());
        }
        clients.insert(key, client.clone());
        Ok(client)
    }

    /// Sends the request. 4xx/5xx are returned as normal responses, not errors.
    pub async fn send(&self, payload: HttpRequestPayload, cancel: CancellationToken) -> AppResult<HttpResponsePayload> {
        let timeout_ms = payload.timeout_ms.filter(|t| *t > 0).unwrap_or(DEFAULT_TIMEOUT_MS);
        let client = self.client(payload.follow_redirects.unwrap_or(true), payload.verify_ssl.unwrap_or(true), payload.tls.as_ref())?;
        let request = build_request(&client, &payload)?;

        let work = async {
            let started = Instant::now();
            let response = client.execute(request).await.map_err(map_reqwest_error)?;
            let status = response.status();
            let headers = collect_headers(response.headers());
            let content_type = response
                .headers()
                .get(CONTENT_TYPE)
                .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
                .unwrap_or_default();
            let bytes = response.bytes().await.map_err(map_reqwest_error)?;
            let time_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            let (body, is_base64) = encode_body(&bytes, &content_type);
            Ok(HttpResponsePayload {
                status: status.as_u16(),
                status_text: status.canonical_reason().unwrap_or("").to_owned(),
                time_ms,
                size_bytes: bytes.len() as u64,
                headers,
                body,
                content_type,
                is_base64,
            })
        };

        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(AppError::Cancelled),
            res = tokio::time::timeout(Duration::from_millis(timeout_ms), work) => {
                res.unwrap_or(Err(AppError::Timeout(timeout_ms)))
            }
        }
    }
}

impl HttpEngine {
    /// Streams the response body to `on_event` as UTF-8 text chunks. The timeout only covers the
    /// time until the response head arrives (streams such as SSE may stay open indefinitely).
    pub async fn stream(
        &self,
        payload: HttpRequestPayload,
        cancel: CancellationToken,
        on_event: impl Fn(StreamEvent),
    ) -> AppResult<()> {
        let timeout_ms = payload.timeout_ms.filter(|t| *t > 0).unwrap_or(DEFAULT_TIMEOUT_MS);
        let client = self.client(payload.follow_redirects.unwrap_or(true), payload.verify_ssl.unwrap_or(true), payload.tls.as_ref())?;
        let request = build_request(&client, &payload)?;
        let started = Instant::now();

        let mut response = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(AppError::Cancelled),
            res = tokio::time::timeout(Duration::from_millis(timeout_ms), client.execute(request)) => match res {
                Err(_) => return Err(AppError::Timeout(timeout_ms)),
                Ok(r) => r.map_err(map_reqwest_error)?,
            },
        };
        let content_type = response
            .headers()
            .get(CONTENT_TYPE)
            .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
            .unwrap_or_default();
        on_event(StreamEvent::Head {
            status: response.status().as_u16(),
            status_text: response.status().canonical_reason().unwrap_or("").to_owned(),
            headers: collect_headers(response.headers()),
            content_type,
        });

        let mut decoder = Utf8Stream::default();
        let mut size: u64 = 0;
        loop {
            let chunk = tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(AppError::Cancelled),
                c = response.chunk() => c.map_err(map_reqwest_error)?,
            };
            let Some(bytes) = chunk else { break };
            size += bytes.len() as u64;
            let text = decoder.push(&bytes);
            if !text.is_empty() {
                on_event(StreamEvent::Chunk { text });
            }
        }
        let tail = decoder.finish();
        if !tail.is_empty() {
            on_event(StreamEvent::Chunk { text: tail });
        }
        on_event(StreamEvent::End { time_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX), size_bytes: size });
        Ok(())
    }
}

/// Incremental UTF-8 decoding that keeps a multi-byte character split across chunks intact.
#[derive(Default)]
pub struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        match std::str::from_utf8(&self.pending) {
            Ok(s) => {
                let out = s.to_owned();
                self.pending.clear();
                out
            }
            Err(e) if e.error_len().is_none() => {
                // Incomplete sequence at the end: emit the valid prefix, keep the rest.
                let valid = e.valid_up_to();
                let out = String::from_utf8_lossy(&self.pending[..valid]).into_owned();
                self.pending.drain(..valid);
                out
            }
            Err(_) => {
                let out = String::from_utf8_lossy(&self.pending).into_owned();
                self.pending.clear();
                out
            }
        }
    }

    pub fn finish(&mut self) -> String {
        let out = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        out
    }
}

pub fn build_request(client: &Client, payload: &HttpRequestPayload) -> AppResult<reqwest::Request> {
    let method = Method::from_bytes(payload.method.to_uppercase().as_bytes())
        .map_err(|_| AppError::InvalidRequest(format!("Unsupported method: {}", payload.method)))?;
    let url = Url::parse(payload.url.trim()).map_err(|e| AppError::InvalidRequest(format!("Invalid URL: {e}")))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(AppError::InvalidRequest(format!("Unsupported protocol: {}:", url.scheme())));
    }

    let mut headers = HeaderMap::new();
    for (key, value) in &payload.headers {
        if STRIPPED_HEADERS.contains(&key.to_ascii_lowercase().as_str()) {
            continue;
        }
        let name = HeaderName::from_bytes(key.trim().as_bytes())
            .map_err(|_| AppError::InvalidRequest(format!("Invalid header name: {key}")))?;
        let value = HeaderValue::from_str(value)
            .map_err(|_| AppError::InvalidRequest(format!("Invalid header value: {key}")))?;
        headers.append(name, value);
    }

    let can_have_body = method != Method::GET && method != Method::HEAD;
    let multipart = payload.multipart.as_ref().filter(|_| can_have_body);
    if multipart.is_some() {
        // reqwest sets multipart/form-data with its own boundary.
        headers.remove(reqwest::header::CONTENT_TYPE);
    }
    let mut builder = client.request(method, url).headers(headers);
    if let Some(parts) = multipart {
        builder = builder.multipart(build_form(parts)?);
    } else if let (true, Some(body)) = (can_have_body, payload.body.as_ref()) {
        builder = builder.body(body.clone());
    }
    builder.build().map_err(|e| AppError::InvalidRequest(e.to_string()))
}

fn build_form(parts: &[MultipartPart]) -> AppResult<reqwest::multipart::Form> {
    let mut form = reqwest::multipart::Form::new();
    for p in parts {
        let file_bytes = if let Some(path) = &p.file_path {
            let meta = std::fs::metadata(path).map_err(|e| AppError::InvalidRequest(format!("Cannot read file {path}: {e}")))?;
            if meta.len() > MAX_PART_BYTES {
                return Err(AppError::InvalidRequest(format!("File {path} is larger than 100 MB")));
            }
            Some(std::fs::read(path).map_err(|e| AppError::InvalidRequest(format!("Cannot read file {path}: {e}")))?)
        } else if let Some(data) = &p.data_base64 {
            Some(
                base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .map_err(|e| AppError::InvalidRequest(format!("Invalid file data for \"{}\": {e}", p.name)))?,
            )
        } else {
            None
        };
        form = match file_bytes {
            Some(bytes) => {
                let file_name = p.file_name.clone().unwrap_or_else(|| "file".into());
                let mut part = reqwest::multipart::Part::bytes(bytes).file_name(file_name);
                if let Some(ct) = p.content_type.as_deref().filter(|c| !c.is_empty()) {
                    part = part.mime_str(ct).map_err(|e| AppError::InvalidRequest(format!("Invalid content type {ct}: {e}")))?;
                }
                form.part(p.name.clone(), part)
            }
            None => form.text(p.name.clone(), p.value.clone().unwrap_or_default()),
        };
    }
    Ok(form)
}

fn collect_headers(headers: &HeaderMap) -> Vec<HeaderEntry> {
    headers
        .iter()
        .map(|(k, v)| HeaderEntry { key: k.as_str().to_owned(), value: String::from_utf8_lossy(v.as_bytes()).into_owned() })
        .collect()
}

fn map_reqwest_error(e: reqwest::Error) -> AppError {
    if e.is_builder() {
        return AppError::InvalidRequest(e.to_string());
    }
    // Walk the source chain: it carries the root cause (DNS failure, refused connection, TLS error…).
    let mut code = NetworkCode::Other;
    let mut message = e.to_string();
    let mut source = e.source();
    while let Some(s) = source {
        if let Some(io) = s.downcast_ref::<std::io::Error>() {
            if io.kind() == std::io::ErrorKind::ConnectionRefused {
                code = NetworkCode::ConnectionRefused;
            }
        }
        message = format!("{message}: {s}");
        source = s.source();
    }
    if code == NetworkCode::Other {
        code = classify_message(&message);
    }
    AppError::network(code, message)
}

/// Fallback classification for errors that only expose text (hyper/rustls wrap their causes).
pub fn classify_message(message: &str) -> NetworkCode {
    let m = message.to_ascii_lowercase();
    if m.contains("connection refused") {
        NetworkCode::ConnectionRefused
    } else if m.contains("dns error") || m.contains("failed to lookup address") || m.contains("nodename nor servname") {
        NetworkCode::HostNotFound
    } else if m.contains("unknownissuer") || m.contains("self-signed") || m.contains("self signed") {
        NetworkCode::SelfSignedCert
    } else if m.contains("certificate") {
        NetworkCode::CertInvalid
    } else {
        NetworkCode::Other
    }
}

pub fn is_text_content_type(content_type: &str) -> bool {
    let ct = content_type.to_ascii_lowercase();
    if ct.is_empty() || ct.starts_with("text/") || ct.contains("charset=") {
        return true;
    }
    ["json", "xml", "javascript", "ecmascript", "x-www-form-urlencoded", "graphql", "yaml", "csv"]
        .iter()
        .any(|t| ct.contains(&format!("/{t}")) || ct.contains(&format!("+{t}")))
}

/// Text bodies are returned as UTF-8; anything else (or invalid UTF-8) as base64.
pub fn encode_body(bytes: &[u8], content_type: &str) -> (String, bool) {
    if is_text_content_type(content_type) {
        if let Ok(s) = std::str::from_utf8(bytes) {
            return (s.to_owned(), false);
        }
    }
    (base64::engine::general_purpose::STANDARD.encode(bytes), true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn payload(method: &str, url: &str) -> HttpRequestPayload {
        HttpRequestPayload {
            request_id: "t".into(),
            method: method.into(),
            url: url.into(),
            headers: HashMap::new(),
            body: None,
            multipart: None,
            timeout_ms: Some(5_000),
            verify_ssl: Some(true),
            follow_redirects: Some(true),
            tls: None,
        }
    }

    /// Minimal one-shot HTTP server; `delay_ms` simulates a slow upstream.
    async fn serve_once(status_line: &'static str, content_type: &'static str, body: &'static [u8], delay_ms: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                let head = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nX-Test: 1\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(head.as_bytes()).await;
                let _ = sock.write_all(body).await;
            }
        });
        format!("http://{addr}/")
    }

    #[test]
    fn classifies_error_messages() {
        assert_eq!(classify_message("error sending request: dns error: failed to lookup address"), NetworkCode::HostNotFound);
        assert_eq!(classify_message("invalid peer certificate: UnknownIssuer"), NetworkCode::SelfSignedCert);
        assert_eq!(classify_message("invalid peer certificate: Expired"), NetworkCode::CertInvalid);
        assert_eq!(classify_message("connection reset"), NetworkCode::Other);
    }

    #[test]
    fn detects_text_content_types() {
        assert!(is_text_content_type("application/json; charset=utf-8"));
        assert!(is_text_content_type("application/problem+json"));
        assert!(is_text_content_type("text/html"));
        assert!(is_text_content_type(""));
        assert!(!is_text_content_type("image/png"));
        assert!(!is_text_content_type("application/octet-stream"));
    }

    #[test]
    fn encodes_binary_as_base64() {
        assert_eq!(encode_body(b"hi", "text/plain"), ("hi".into(), false));
        assert_eq!(encode_body(&[0xff, 0x00], "image/png"), ("/wA=".into(), true));
        assert_eq!(encode_body(&[0xff, 0xfe], "text/plain"), ("//4=".into(), true));
    }

    #[test]
    fn rejects_invalid_requests() {
        let client = Client::new();
        assert!(matches!(build_request(&client, &payload("GET", "not a url")), Err(AppError::InvalidRequest(_))));
        assert!(matches!(build_request(&client, &payload("GET", "ftp://x.com")), Err(AppError::InvalidRequest(_))));
        let mut bad_header = payload("GET", "http://x.com");
        bad_header.headers.insert("bad header".into(), "v".into());
        assert!(matches!(build_request(&client, &bad_header), Err(AppError::InvalidRequest(_))));
    }

    #[test]
    fn get_drops_body_and_post_keeps_it() {
        let client = Client::new();
        let mut p = payload("GET", "http://x.com");
        p.body = Some("x".into());
        assert!(build_request(&client, &p).unwrap().body().is_none());
        p.method = "post".into();
        assert!(build_request(&client, &p).unwrap().body().is_some());
    }

    #[test]
    fn builds_multipart_with_text_base64_and_file_parts() {
        let client = Client::new();
        let path = std::env::temp_dir().join(format!("pigeon-mp-{}.txt", std::process::id()));
        std::fs::write(&path, b"from disk").unwrap();
        let mut p = payload("POST", "http://x.com");
        p.headers.insert("Content-Type".into(), "application/json".into());
        p.multipart = Some(vec![
            MultipartPart { name: "title".into(), value: Some("hi".into()), file_name: None, content_type: None, data_base64: None, file_path: None },
            MultipartPart { name: "a".into(), value: None, file_name: Some("a.bin".into()), content_type: Some("application/octet-stream".into()), data_base64: Some("AAEC".into()), file_path: None },
            MultipartPart { name: "b".into(), value: None, file_name: Some("b.txt".into()), content_type: None, data_base64: None, file_path: Some(path.to_string_lossy().into()) },
        ]);
        let req = build_request(&client, &p).unwrap();
        let ct = req.headers().get(CONTENT_TYPE).unwrap().to_str().unwrap();
        assert!(ct.starts_with("multipart/form-data; boundary="), "{ct}");
        let _ = std::fs::remove_file(&path);

        p.multipart = Some(vec![MultipartPart { name: "x".into(), value: None, file_name: None, content_type: None, data_base64: None, file_path: Some("/definitely/missing".into()) }]);
        assert!(matches!(build_request(&client, &p), Err(AppError::InvalidRequest(_))));
    }

    #[tokio::test]
    async fn sends_multipart_file_from_disk() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/upload", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut received = Vec::new();
            let mut buf = [0u8; 8192];
            // Read until the closing multipart boundary arrives.
            while !String::from_utf8_lossy(&received).contains("--\r\n") {
                let n = sock.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                received.extend_from_slice(&buf[..n]);
            }
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").await.unwrap();
            String::from_utf8_lossy(&received).into_owned()
        });
        let path = std::env::temp_dir().join(format!("pigeon-up-{}.txt", std::process::id()));
        std::fs::write(&path, b"file body from disk").unwrap();
        let mut p = payload("POST", &url);
        p.multipart = Some(vec![
            MultipartPart { name: "title".into(), value: Some("Merhaba".into()), file_name: None, content_type: None, data_base64: None, file_path: None },
            MultipartPart { name: "doc".into(), value: None, file_name: Some("note.txt".into()), content_type: Some("text/plain".into()), data_base64: None, file_path: Some(path.to_string_lossy().into()) },
        ]);
        let res = HttpEngine::default().send(p, CancellationToken::new()).await.unwrap();
        let req = server.await.unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(res.status, 200);
        assert!(req.contains("multipart/form-data; boundary="), "{req}");
        assert!(req.contains("name=\"title\"\r\n\r\nMerhaba"), "{req}");
        assert!(req.contains("filename=\"note.txt\""), "{req}");
        assert!(req.contains("file body from disk"), "{req}");
    }

    #[test]
    fn utf8_stream_keeps_split_characters() {
        let mut d = Utf8Stream::default();
        let bytes = "ağ✓".as_bytes();
        let mut out = String::new();
        for b in bytes {
            out.push_str(&d.push(&[*b]));
        }
        out.push_str(&d.finish());
        assert_eq!(out, "ağ✓");
    }

    #[tokio::test]
    async fn streams_chunks_with_head_and_end() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/events", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = sock.read(&mut buf).await;
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
            for i in 1..=3 {
                let body = format!("data: {i}\n\n");
                sock.write_all(format!("{:x}\r\n{body}\r\n", body.len()).as_bytes()).await.unwrap();
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            sock.write_all(b"0\r\n\r\n").await.unwrap();
        });
        let events = std::sync::Mutex::new(Vec::new());
        let mut p = payload("GET", &url);
        p.timeout_ms = Some(100); // shorter than the stream: must only apply to the head
        HttpEngine::default()
            .stream(p, CancellationToken::new(), |e| events.lock().unwrap().push(e))
            .await
            .unwrap();
        let events = events.into_inner().unwrap();
        assert!(matches!(events.first(), Some(StreamEvent::Head { status: 200, .. })));
        let text: String = events.iter().filter_map(|e| if let StreamEvent::Chunk { text } = e { Some(text.as_str()) } else { None }).collect();
        assert_eq!(text, "data: 1\n\ndata: 2\n\ndata: 3\n\n");
        assert!(matches!(events.last(), Some(StreamEvent::End { size_bytes: 27, .. })));
    }

    #[tokio::test]
    async fn returns_4xx_as_normal_response() {
        let url = serve_once("404 Not Found", "application/json", br#"{"error":"nope"}"#, 0).await;
        let res = HttpEngine::default().send(payload("GET", &url), CancellationToken::new()).await.unwrap();
        assert_eq!(res.status, 404);
        assert_eq!(res.status_text, "Not Found");
        assert_eq!(res.body, r#"{"error":"nope"}"#);
        assert_eq!(res.size_bytes, 16);
        assert!(!res.is_base64);
        assert!(res.headers.contains(&HeaderEntry { key: "x-test".into(), value: "1".into() }));
    }

    #[tokio::test]
    async fn cancellation_aborts_request() {
        let url = serve_once("200 OK", "text/plain", b"late", 3_000).await;
        let token = CancellationToken::new();
        let t2 = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            t2.cancel();
        });
        let started = Instant::now();
        let res = HttpEngine::default().send(payload("GET", &url), token).await;
        assert!(matches!(res, Err(AppError::Cancelled)));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn timeout_is_reported() {
        let url = serve_once("200 OK", "text/plain", b"late", 3_000).await;
        let mut p = payload("GET", &url);
        p.timeout_ms = Some(150);
        let res = HttpEngine::default().send(p, CancellationToken::new()).await;
        assert!(matches!(res, Err(AppError::Timeout(150))));
    }

    #[tokio::test]
    async fn connection_refused_is_network_error() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        drop(listener);
        let res = HttpEngine::default().send(payload("GET", &url), CancellationToken::new()).await;
        assert!(matches!(res, Err(AppError::Network { code: NetworkCode::ConnectionRefused, .. })));
    }

    mod mtls {
        use super::*;
        use crate::http::types::ClientCertFiles;
        use rcgen::{BasicConstraints, CertificateParams, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair};
        use std::sync::Arc;
        use tokio_rustls::rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
        use tokio_rustls::rustls::server::WebPkiClientVerifier;
        use tokio_rustls::rustls::{RootCertStore, ServerConfig};
        use tokio_rustls::TlsAcceptor;

        struct Pki {
            dir: std::path::PathBuf,
            ca: String,
            server_cert: String,
            server_key: String,
        }

        impl Pki {
            fn path(&self, name: &str) -> String {
                self.dir.join(name).to_string_lossy().into_owned()
            }
        }

        /// A throwaway CA with a localhost server certificate and a client certificate.
        fn pki(tag: &str) -> Pki {
            let dir = std::env::temp_dir().join(format!("pigeon-mtls-{tag}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
            ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
            let ca_key = KeyPair::generate().unwrap();
            let ca_cert = ca_params.self_signed(&ca_key).unwrap();
            let issuer = Issuer::new(ca_params, ca_key);

            let server_key = KeyPair::generate().unwrap();
            let server_cert = CertificateParams::new(vec!["localhost".to_string()]).unwrap().signed_by(&server_key, &issuer).unwrap();

            let mut client_params = CertificateParams::new(Vec::<String>::new()).unwrap();
            client_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ClientAuth];
            let client_key = KeyPair::generate().unwrap();
            let client_cert = client_params.signed_by(&client_key, &issuer).unwrap();

            std::fs::write(dir.join("ca.pem"), ca_cert.pem()).unwrap();
            std::fs::write(dir.join("client.pem"), client_cert.pem()).unwrap();
            std::fs::write(dir.join("client.key"), client_key.serialize_pem()).unwrap();
            std::fs::write(dir.join("combined.pem"), format!("{}{}", client_cert.pem(), client_key.serialize_pem())).unwrap();
            Pki { dir, ca: ca_cert.pem(), server_cert: server_cert.pem(), server_key: server_key.serialize_pem() }
        }

        /// HTTPS server on localhost that requires a client certificate issued by the test CA.
        async fn mtls_server(pki: &Pki) -> u16 {
            let mut roots = RootCertStore::empty();
            roots.add(CertificateDer::from_pem_slice(pki.ca.as_bytes()).unwrap()).unwrap();
            let verifier = WebPkiClientVerifier::builder(Arc::new(roots)).build().unwrap();
            let config = ServerConfig::builder()
                .with_client_cert_verifier(verifier)
                .with_single_cert(
                    vec![CertificateDer::from_pem_slice(pki.server_cert.as_bytes()).unwrap()],
                    PrivateKeyDer::from_pem_slice(pki.server_key.as_bytes()).unwrap(),
                )
                .unwrap();
            let acceptor = TlsAcceptor::from(Arc::new(config));
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                loop {
                    let Ok((tcp, _)) = listener.accept().await else { break };
                    let acceptor = acceptor.clone();
                    tokio::spawn(async move {
                        let Ok(mut tls) = acceptor.accept(tcp).await else { return };
                        let mut buf = [0u8; 4096];
                        let _ = tls.read(&mut buf).await;
                        let _ = tls.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 7\r\nConnection: close\r\n\r\nmtls-ok").await;
                        let _ = tls.shutdown().await;
                    });
                }
            });
            port
        }

        fn with_tls(port: u16, tls: Option<TlsOptions>) -> HttpRequestPayload {
            HttpRequestPayload { tls, ..payload("GET", &format!("https://localhost:{port}/")) }
        }

        #[tokio::test]
        async fn sends_the_client_certificate_and_trusts_the_custom_ca() {
            let pki = pki("ok");
            let port = mtls_server(&pki).await;
            let engine = HttpEngine::default();
            let tls = TlsOptions {
                ca_files: vec![pki.path("ca.pem")],
                client_cert: Some(ClientCertFiles { cert_file: pki.path("client.pem"), key_file: pki.path("client.key") }),
            };
            let res = engine.send(with_tls(port, Some(tls)), CancellationToken::new()).await.unwrap();
            assert_eq!((res.status, res.body.as_str()), (200, "mtls-ok"));

            // Certificate and key in one file work too.
            let combined = TlsOptions {
                ca_files: vec![pki.path("ca.pem")],
                client_cert: Some(ClientCertFiles { cert_file: pki.path("combined.pem"), key_file: pki.path("combined.pem") }),
            };
            assert_eq!(engine.send(with_tls(port, Some(combined)), CancellationToken::new()).await.unwrap().status, 200);
            let _ = std::fs::remove_dir_all(&pki.dir);
        }

        #[tokio::test]
        async fn fails_without_the_client_certificate_or_the_ca() {
            let pki = pki("fail");
            let port = mtls_server(&pki).await;
            let engine = HttpEngine::default();
            let ca_only = TlsOptions { ca_files: vec![pki.path("ca.pem")], client_cert: None };
            assert!(engine.send(with_tls(port, Some(ca_only)), CancellationToken::new()).await.is_err());
            let err = engine.send(with_tls(port, None), CancellationToken::new()).await.unwrap_err();
            assert!(matches!(err, AppError::Network { .. }), "{err:?}");
            let _ = std::fs::remove_dir_all(&pki.dir);
        }

        #[test]
        fn explains_bad_files() {
            let pki = pki("bad");
            std::fs::write(pki.dir.join("empty.pem"), "not a certificate").unwrap();
            let msg = |tls: TlsOptions| match apply_tls(Client::builder(), &tls) {
                Err(e) => e.to_string(),
                Ok(_) => "ok".into(),
            };
            assert!(msg(TlsOptions { ca_files: vec![pki.path("missing.pem")], client_cert: None }).starts_with("CA certificate "));
            assert!(msg(TlsOptions { ca_files: vec![pki.path("empty.pem")], client_cert: None }).contains("no certificates found"));
            let no_key = TlsOptions { ca_files: vec![], client_cert: Some(ClientCertFiles { cert_file: pki.path("client.pem"), key_file: pki.path("client.pem") }) };
            assert!(msg(no_key).contains("unencrypted PKCS#8"));
            let _ = std::fs::remove_dir_all(&pki.dir);
        }
    }
}

