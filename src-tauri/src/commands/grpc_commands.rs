//! gRPC commands: describe a server (reflection or .proto files) and invoke a method.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use prost_reflect::DescriptorPool;
use serde::Deserialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::grpc::{self, GrpcCall, GrpcResult, ServiceInfo};
use crate::http::types::TlsOptions;
use crate::AppState;

/// Schemas by source, so a call does not reflect again after "Load services".
#[derive(Default)]
pub struct GrpcState {
    pools: Mutex<HashMap<String, DescriptorPool>>,
    /// Open interactive streams: request id → (input type, message sender).
    streams: Mutex<HashMap<String, (prost_reflect::MessageDescriptor, tokio::sync::mpsc::Sender<prost_reflect::DynamicMessage>)>>,
}

fn cache_key(url: &str, protos: &[String], imports: &[String], sources: &[grpc::ProtoSource]) -> String {
    if !sources.is_empty() {
        return format!("sources:{}", sources.iter().map(|s| format!("{}:{}", s.name, s.content.len())).collect::<Vec<_>>().join("|"));
    }
    if protos.is_empty() {
        format!("reflection:{}", url.trim())
    } else {
        format!("proto:{}#{}", protos.join("|"), imports.join("|"))
    }
}

impl GrpcState {
    fn get(&self, key: &str) -> Option<DescriptorPool> {
        self.pools.lock().ok().and_then(|m| m.get(key).cloned())
    }
    fn put(&self, key: String, pool: DescriptorPool) {
        if let Ok(mut m) = self.pools.lock() {
            m.insert(key, pool);
        }
    }
}

async fn load_pool(url: &str, protos: &[String], imports: &[String], sources: &[grpc::ProtoSource], tls: Option<&TlsOptions>, verify: bool, timeout: Duration) -> AppResult<DescriptorPool> {
    if protos.is_empty() && !sources.is_empty() {
        return grpc::pool_from_sources(sources);
    }
    if protos.is_empty() {
        let channel = grpc::connect(url, tls, verify, timeout).await?;
        grpc::pool_from_reflection(channel, timeout).await
    } else {
        let (p, i) = (protos.to_vec(), imports.to_vec());
        tauri::async_runtime::spawn_blocking(move || grpc::pool_from_protos(&p, &i)).await.map_err(|e| AppError::Internal(e.to_string()))?
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DescribeArgs {
    pub url: String,
    #[serde(default)]
    pub proto_files: Vec<String>,
    #[serde(default)]
    pub import_paths: Vec<String>,
    #[serde(default)]
    pub proto_sources: Vec<grpc::ProtoSource>,
    #[serde(default)]
    pub tls: Option<TlsOptions>,
    #[serde(default)]
    pub verify_ssl: Option<bool>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[tauri::command]
pub async fn grpc_describe(grpc_state: State<'_, GrpcState>, args: DescribeArgs) -> AppResult<Vec<ServiceInfo>> {
    let timeout = Duration::from_millis(args.timeout_ms.unwrap_or(15_000));
    let pool = load_pool(&args.url, &args.proto_files, &args.import_paths, &args.proto_sources, args.tls.as_ref(), args.verify_ssl.unwrap_or(true), timeout).await?;
    let services = grpc::describe(&pool);
    grpc_state.put(cache_key(&args.url, &args.proto_files, &args.import_paths, &args.proto_sources), pool);
    Ok(services)
}

/// Responses are also streamed through `on_message` as they arrive. Cancel with `cancel_http_request`.
#[tauri::command]
pub async fn grpc_invoke(state: State<'_, AppState>, grpc_state: State<'_, GrpcState>, call: GrpcCall, on_message: tauri::ipc::Channel<String>) -> AppResult<GrpcResult> {
    let registration = state.cancellations.register(&call.request_id);
    let result = async {
        let timeout = Duration::from_millis(call.timeout_ms.unwrap_or(30_000).max(1));
        let verify = call.verify_ssl.unwrap_or(true);
        let key = cache_key(&call.url, &call.proto_files, &call.import_paths, &call.proto_sources);
        let pool = match grpc_state.get(&key) {
            Some(p) => p,
            None => {
                let p = load_pool(&call.url, &call.proto_files, &call.import_paths, &call.proto_sources, call.tls.as_ref(), verify, timeout).await?;
                grpc_state.put(key, p.clone());
                p
            }
        };
        let method = grpc::find_method(&pool, &call.service, &call.method)?;
        let channel = grpc::connect(&call.url, call.tls.as_ref(), verify, timeout).await?;
        grpc::invoke(channel, &method, &call, registration.token.clone(), |json| {
            let _ = on_message.send(json.to_string());
        })
        .await
    }
    .await;
    state.cancellations.finish(&call.request_id, &registration);
    result
}

async fn pool_for(grpc_state: &GrpcState, call: &GrpcCall) -> AppResult<DescriptorPool> {
    let key = cache_key(&call.url, &call.proto_files, &call.import_paths, &call.proto_sources);
    if let Some(p) = grpc_state.get(&key) {
        return Ok(p);
    }
    let timeout = Duration::from_millis(call.timeout_ms.unwrap_or(30_000).max(1));
    let p = load_pool(&call.url, &call.proto_files, &call.import_paths, &call.proto_sources, call.tls.as_ref(), call.verify_ssl.unwrap_or(true), timeout).await?;
    grpc_state.put(key, p.clone());
    Ok(p)
}

/// Opens an interactive client/bidi streaming call. `call.messages` are sent first; send more with
/// `grpc_stream_send`, close the request side with `grpc_stream_end`, abort with `cancel_http_request`.
/// Resolves when the call has finished (its result is the last event).
#[tauri::command]
pub async fn grpc_stream_open(state: State<'_, AppState>, grpc_state: State<'_, GrpcState>, call: GrpcCall, on_event: tauri::ipc::Channel<grpc::StreamEvent>) -> AppResult<()> {
    let registration = state.cancellations.register(&call.request_id);
    let result = async {
        let pool = pool_for(&grpc_state, &call).await?;
        let method = grpc::find_method(&pool, &call.service, &call.method)?;
        let initial = grpc::parse_messages(&method.input(), &call.messages)?;
        let channel = grpc::connect(&call.url, call.tls.as_ref(), call.verify_ssl.unwrap_or(true), Duration::from_secs(30)).await?;
        let (tx, rx) = tokio::sync::mpsc::channel(256);
        for m in initial {
            tx.send(m).await.map_err(|_| AppError::Internal("stream closed".into()))?;
        }
        if let Ok(mut s) = grpc_state.streams.lock() {
            s.insert(call.request_id.clone(), (method.input(), tx));
        }
        let _ = on_event.send(grpc::StreamEvent::Opened);
        let mut stream_call = call.clone();
        stream_call.timeout_ms = None; // interactive: no overall deadline
        grpc::stream_session(channel, &method, &stream_call, rx, registration.token.clone(), |e| {
            let _ = on_event.send(e);
        })
        .await
    }
    .await;
    if let Ok(mut s) = grpc_state.streams.lock() {
        s.remove(&call.request_id);
    }
    state.cancellations.finish(&call.request_id, &registration);
    result
}

#[tauri::command]
pub async fn grpc_stream_send(grpc_state: State<'_, GrpcState>, request_id: String, message: String) -> AppResult<()> {
    let (desc, tx) = grpc_state
        .streams
        .lock()
        .ok()
        .and_then(|s| s.get(&request_id).cloned())
        .ok_or_else(|| AppError::InvalidRequest("The stream is not open (or its request side was ended)".into()))?;
    let msg = grpc::parse_messages(&desc, std::slice::from_ref(&message))?.remove(0);
    tx.send(msg).await.map_err(|_| AppError::InvalidRequest("The stream has finished".into()))
}

/// Half-closes: no more messages; the server can still answer.
#[tauri::command]
pub fn grpc_stream_end(grpc_state: State<'_, GrpcState>, request_id: String) -> bool {
    grpc_state.streams.lock().ok().and_then(|mut s| s.remove(&request_id)).is_some()
}

/// Schema + method for the gRPC-Web codec (the HTTP part is done by the frontend).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodecArgs {
    pub service: String,
    pub method: String,
    #[serde(default)]
    pub proto_files: Vec<String>,
    #[serde(default)]
    pub import_paths: Vec<String>,
    #[serde(default)]
    pub proto_sources: Vec<grpc::ProtoSource>,
}

async fn codec_method(grpc_state: &GrpcState, args: &CodecArgs) -> AppResult<prost_reflect::MethodDescriptor> {
    if args.proto_files.is_empty() && args.proto_sources.is_empty() {
        return Err(AppError::InvalidRequest("gRPC-Web needs the .proto files of the service (Import .proto…)".into()));
    }
    let key = cache_key("", &args.proto_files, &args.import_paths, &args.proto_sources);
    let pool = match grpc_state.get(&key) {
        Some(p) => p,
        None => {
            let p = load_pool("", &args.proto_files, &args.import_paths, &args.proto_sources, None, true, Duration::from_secs(10)).await?;
            grpc_state.put(key, p.clone());
            p
        }
    };
    grpc::find_method(&pool, &args.service, &args.method)
}

/// JSON message → protobuf bytes (base64) for gRPC-Web, plus the request path.
#[tauri::command]
pub async fn grpc_codec_encode(grpc_state: State<'_, GrpcState>, args: CodecArgs, message: String) -> AppResult<(String, String)> {
    use base64::Engine;
    use prost::Message;
    let method = codec_method(&grpc_state, &args).await?;
    if method.is_client_streaming() {
        return Err(AppError::InvalidRequest("gRPC-Web supports unary and server-streaming methods only".into()));
    }
    let msg = grpc::parse_messages(&method.input(), std::slice::from_ref(&message))?.remove(0);
    let path = format!("/{}/{}", method.parent_service().full_name(), method.name());
    Ok((path, base64::engine::general_purpose::STANDARD.encode(msg.encode_to_vec())))
}

/// Protobuf response messages (base64) → JSON.
#[tauri::command]
pub async fn grpc_codec_decode(grpc_state: State<'_, GrpcState>, args: CodecArgs, messages: Vec<String>) -> AppResult<Vec<String>> {
    use base64::Engine;
    let method = codec_method(&grpc_state, &args).await?;
    messages
        .iter()
        .map(|b64| {
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| AppError::InvalidRequest(e.to_string()))?;
            let msg = prost_reflect::DynamicMessage::decode(method.output(), bytes.as_slice()).map_err(|e| AppError::InvalidRequest(format!("The response does not match {}: {e}", method.output().full_name())))?;
            Ok(grpc::message_json(&msg))
        })
        .collect()
}
