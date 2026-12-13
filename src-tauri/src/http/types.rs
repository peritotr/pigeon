use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// One multipart/form-data part (mirrors `MultipartPart`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultipartPart {
    pub name: String,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub content_type: Option<String>,
    #[serde(default)]
    pub data_base64: Option<String>,
    #[serde(default)]
    pub file_path: Option<String>,
}

/// PEM certificate + private key files for client (mutual TLS) authentication.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClientCertFiles {
    pub cert_file: String,
    pub key_file: String,
}

/// Extra TLS material for one request (paths picked in Settings → Certificates).
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TlsOptions {
    /// PEM files with CA certificates trusted in addition to the system roots.
    #[serde(default)]
    pub ca_files: Vec<String>,
    #[serde(default)]
    pub client_cert: Option<ClientCertFiles>,
}

/// Mirrors `src/types/http.ts`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestPayload {
    pub request_id: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub multipart: Option<Vec<MultipartPart>>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub verify_ssl: Option<bool>,
    #[serde(default)]
    pub follow_redirects: Option<bool>,
    #[serde(default)]
    pub tls: Option<TlsOptions>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HeaderEntry {
    pub key: String,
    pub value: String,
}

/// Streaming response events (mirrors `StreamEvent` in the frontend and the proxy's NDJSON lines).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum StreamEvent {
    #[serde(rename_all = "camelCase")]
    Head { status: u16, status_text: String, headers: Vec<HeaderEntry>, content_type: String },
    Chunk { text: String },
    #[serde(rename_all = "camelCase")]
    End { time_ms: u64, size_bytes: u64 },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponsePayload {
    pub status: u16,
    pub status_text: String,
    pub time_ms: u64,
    pub size_bytes: u64,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub content_type: String,
    pub is_base64: bool,
}
