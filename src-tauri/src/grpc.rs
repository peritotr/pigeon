//! gRPC client without generated code: schemas come from server reflection or from .proto files
//! compiled at runtime (protox), messages are `prost_reflect::DynamicMessage` converted to and from
//! JSON (proto3 JSON mapping). All four call types are supported; client-streaming messages are
//! sent as a list, responses are collected (and reported one by one through `on_message`).
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::time::{Duration, Instant};

use prost::Message;
use prost_reflect::{DescriptorPool, DynamicMessage, MessageDescriptor, MethodDescriptor, SerializeOptions};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use tonic::codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder};
use tonic::metadata::{AsciiMetadataKey, AsciiMetadataValue, BinaryMetadataKey, BinaryMetadataValue, KeyAndValueRef, MetadataMap};
use tonic::transport::{Certificate, Channel, ClientTlsConfig, Endpoint, Identity};
use tonic::{Code, Status};

use crate::error::{AppError, AppResult};
use crate::http::types::TlsOptions;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_RESPONSES: usize = 10_000;

// ---------- target ----------

/// `grpc://host:port` (plaintext), `grpcs://host:port` (TLS); http(s):// and bare host:port too.
pub fn parse_target(url: &str) -> AppResult<(String, bool)> {
    let t = url.trim();
    let (rest, tls) = if let Some(r) = t.strip_prefix("grpcs://") {
        (r, true)
    } else if let Some(r) = t.strip_prefix("grpc://") {
        (r, false)
    } else if let Some(r) = t.strip_prefix("https://") {
        (r, true)
    } else if let Some(r) = t.strip_prefix("http://") {
        (r, false)
    } else {
        (t, false)
    };
    let authority = rest.split('/').next().unwrap_or_default();
    if authority.is_empty() || authority.contains(char::is_whitespace) {
        return Err(AppError::InvalidRequest(format!("Invalid gRPC address {url:?}; use grpc://host:port or grpcs://host:port")));
    }
    let with_port = if authority.rsplit_once(':').is_some_and(|(_, p)| p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty()) && !authority.ends_with(']') {
        authority.to_string()
    } else {
        format!("{authority}:{}", if tls { 443 } else { 80 })
    };
    Ok((format!("{}://{with_port}", if tls { "https" } else { "http" }), tls))
}

fn read_pem(path: &str) -> AppResult<Vec<u8>> {
    std::fs::read(path).map_err(|e| AppError::InvalidRequest(format!("Cannot read certificate {path}: {e}")))
}

pub async fn connect(url: &str, tls: Option<&TlsOptions>, verify_ssl: bool, timeout: Duration) -> AppResult<Channel> {
    let (uri, secure) = parse_target(url)?;
    let mut endpoint = Endpoint::from_shared(uri.clone()).map_err(|e| AppError::InvalidRequest(format!("Invalid gRPC address: {e}")))?.connect_timeout(CONNECT_TIMEOUT).timeout(timeout);
    if secure {
        if !verify_ssl {
            return Err(AppError::InvalidRequest("gRPC over TLS always verifies the server certificate; trust its CA in Settings → Certificates instead".into()));
        }
        let mut cfg = ClientTlsConfig::new().with_native_roots();
        if let Some(t) = tls {
            for ca in &t.ca_files {
                cfg = cfg.ca_certificate(Certificate::from_pem(read_pem(ca)?));
            }
            if let Some(c) = &t.client_cert {
                cfg = cfg.identity(Identity::from_pem(read_pem(&c.cert_file)?, read_pem(&c.key_file)?));
            }
        }
        endpoint = endpoint.tls_config(cfg).map_err(|e| AppError::InvalidRequest(format!("TLS setup failed: {e}")))?;
    }
    endpoint.connect().await.map_err(|e| network_error(&uri, &e))
}

fn network_error(uri: &str, e: &dyn std::error::Error) -> AppError {
    let mut msg = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        msg = format!("{msg}: {s}");
        src = s.source();
    }
    let code = if msg.contains("Connection refused") {
        crate::error::NetworkCode::ConnectionRefused
    } else if msg.contains("dns error") || msg.contains("failed to lookup") {
        crate::error::NetworkCode::HostNotFound
    } else if msg.to_lowercase().contains("certificate") || msg.contains("tls") {
        crate::error::NetworkCode::CertInvalid
    } else {
        crate::error::NetworkCode::Other
    };
    AppError::Network { code, message: format!("Cannot connect to {uri}: {msg}") }
}

// ---------- schema ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MethodInfo {
    pub name: String,
    pub input_type: String,
    pub output_type: String,
    pub client_streaming: bool,
    pub server_streaming: bool,
    /// JSON skeleton of the input message (all fields with their default values).
    pub template: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub name: String,
    pub methods: Vec<MethodInfo>,
}

pub fn describe(pool: &DescriptorPool) -> Vec<ServiceInfo> {
    let mut out: Vec<ServiceInfo> = pool
        .services()
        .filter(|s| !s.full_name().starts_with("grpc.reflection."))
        .map(|s| ServiceInfo {
            name: s.full_name().to_string(),
            methods: s
                .methods()
                .map(|m| MethodInfo {
                    name: m.name().to_string(),
                    input_type: m.input().full_name().to_string(),
                    output_type: m.output().full_name().to_string(),
                    client_streaming: m.is_client_streaming(),
                    server_streaming: m.is_server_streaming(),
                    template: template_for(&m.input()),
                })
                .collect(),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Pretty JSON with every field of `desc` (nested messages filled one level deep at a time).
pub fn template_for(desc: &MessageDescriptor) -> String {
    fn sample(desc: &MessageDescriptor, depth: usize) -> serde_json::Value {
        let empty = DynamicMessage::new(desc.clone());
        let opts = SerializeOptions::new().skip_default_fields(false);
        let mut value = empty.serialize_with_options(serde_json::value::Serializer, &opts).unwrap_or(serde_json::Value::Null);
        if let serde_json::Value::Object(map) = &mut value {
            for field in desc.fields() {
                if let prost_reflect::Kind::Message(m) = field.kind() {
                    if depth < 3 && !field.is_list() && !field.is_map() && !m.full_name().starts_with("google.protobuf.") {
                        map.insert(field.json_name().to_string(), sample(&m, depth + 1));
                    }
                }
            }
        }
        value
    }
    serde_json::to_string_pretty(&sample(desc, 0)).unwrap_or_else(|_| "{}".into())
}

/// Compiles .proto files (imports are looked up next to each file and in `import_paths`).
pub fn pool_from_protos(files: &[String], import_paths: &[String]) -> AppResult<DescriptorPool> {
    if files.is_empty() {
        return Err(AppError::InvalidRequest("No .proto files given".into()));
    }
    let mut includes: Vec<std::path::PathBuf> = import_paths.iter().map(std::path::PathBuf::from).collect();
    for f in files {
        if !f.ends_with(".proto") {
            return Err(AppError::InvalidRequest(format!("{f} is not a .proto file")));
        }
        if let Some(parent) = std::path::Path::new(f).parent() {
            if !includes.iter().any(|p| p == parent) {
                includes.push(parent.to_path_buf());
            }
        }
    }
    let mut compiler = protox::Compiler::new(&includes).map_err(|e| AppError::InvalidRequest(format!("Proto import paths: {e}")))?;
    compiler.include_imports(true);
    compiler.open_files(files).map_err(|e| AppError::InvalidRequest(format!("Cannot compile the .proto files: {e}")))?;
    Ok(compiler.descriptor_pool())
}

/// A .proto file given by content (e.g. uploaded in the browser and saved with the request).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ProtoSource {
    pub name: String,
    pub content: String,
}

struct SourceResolver(HashMap<String, String>);

impl protox::file::FileResolver for SourceResolver {
    fn open_file(&self, name: &str) -> Result<protox::file::File, protox::Error> {
        let base = name.rsplit('/').next().unwrap_or(name);
        match self.0.get(name).or_else(|| self.0.get(base)) {
            Some(src) => protox::file::File::from_source(name, src),
            None => Err(protox::Error::file_not_found(name)),
        }
    }
}

/// Compiles .proto sources held in memory (imports between them by file name; google/protobuf/* built in).
pub fn pool_from_sources(sources: &[ProtoSource]) -> AppResult<DescriptorPool> {
    if sources.is_empty() {
        return Err(AppError::InvalidRequest("No .proto sources given".into()));
    }
    let map: HashMap<String, String> = sources.iter().map(|s| (s.name.rsplit(['/', '\\']).next().unwrap_or(&s.name).to_string(), s.content.clone())).collect();
    let mut chain = protox::file::ChainFileResolver::new();
    chain.add(SourceResolver(map.clone()));
    chain.add(protox::file::GoogleFileResolver::new());
    let mut compiler = protox::Compiler::with_file_resolver(chain);
    compiler.include_imports(true);
    let mut names: Vec<&String> = map.keys().collect();
    names.sort();
    for name in names {
        compiler.open_file(name).map_err(|e| AppError::InvalidRequest(format!("Cannot compile the .proto files: {e}")))?;
    }
    Ok(compiler.descriptor_pool())
}

macro_rules! reflect_impl {
    ($name:ident, $pb:path) => {
        async fn $name(channel: Channel, timeout: Duration) -> Result<Vec<prost_types::FileDescriptorProto>, Status> {
            use $pb as pb;
            use pb::server_reflection_client::ServerReflectionClient;
            use pb::server_reflection_request::MessageRequest;
            use pb::server_reflection_response::MessageResponse;
            let mut client = ServerReflectionClient::new(channel);
            let mut ask = async |req: MessageRequest| -> Result<MessageResponse, Status> {
                let request = pb::ServerReflectionRequest { host: String::new(), message_request: Some(req) };
                let mut call = tonic::Request::new(tokio_stream::iter(vec![request]));
                call.set_timeout(timeout);
                let mut stream = client.server_reflection_info(call).await?.into_inner();
                match stream.message().await?.and_then(|r| r.message_response) {
                    Some(MessageResponse::ErrorResponse(e)) => Err(Status::new(Code::from_i32(e.error_code), e.error_message)),
                    Some(r) => Ok(r),
                    None => Err(Status::internal("empty reflection response")),
                }
            };
            let services = match ask(MessageRequest::ListServices(String::new())).await? {
                MessageResponse::ListServicesResponse(l) => l.service.into_iter().map(|s| s.name).collect::<Vec<_>>(),
                _ => return Err(Status::internal("unexpected reflection response")),
            };
            let mut files: HashMap<String, prost_types::FileDescriptorProto> = HashMap::new();
            let add = |resp: MessageResponse, files: &mut HashMap<String, prost_types::FileDescriptorProto>| -> Result<(), Status> {
                if let MessageResponse::FileDescriptorResponse(fd) = resp {
                    for bytes in fd.file_descriptor_proto {
                        let file = prost_types::FileDescriptorProto::decode(bytes.as_slice()).map_err(|e| Status::internal(e.to_string()))?;
                        files.insert(file.name().to_string(), file);
                    }
                }
                Ok(())
            };
            for s in services.iter().filter(|s| !s.starts_with("grpc.reflection.")) {
                let resp = ask(MessageRequest::FileContainingSymbol(s.clone())).await?;
                add(resp, &mut files)?;
            }
            // Servers may leave out dependencies they already sent: fetch what is missing.
            for _ in 0..64 {
                let missing: Vec<String> = files.values().flat_map(|f| f.dependency.clone()).filter(|d| !files.contains_key(d)).collect::<HashSet<_>>().into_iter().collect();
                if missing.is_empty() {
                    break;
                }
                let before = files.len();
                for name in missing {
                    // A server may not know a file (e.g. google/protobuf/*); that is handled after the loop.
                    if let Ok(resp) = ask(MessageRequest::FileByFilename(name)).await {
                        add(resp, &mut files)?;
                    }
                }
                if files.len() == before {
                    break;
                }
            }
            Ok(files.into_values().collect())
        }
    };
}
reflect_impl!(reflect_v1, tonic_reflection::pb::v1);
reflect_impl!(reflect_v1alpha, tonic_reflection::pb::v1alpha);

/// Dependencies first, as DescriptorPool requires.
fn sorted_files(files: Vec<prost_types::FileDescriptorProto>) -> Vec<prost_types::FileDescriptorProto> {
    let mut by_name: HashMap<String, prost_types::FileDescriptorProto> = files.into_iter().map(|f| (f.name().to_string(), f)).collect();
    let mut names: Vec<String> = by_name.keys().cloned().collect();
    names.sort();
    let mut out = Vec::new();
    let mut done = HashSet::new();
    fn visit(name: &str, by_name: &mut HashMap<String, prost_types::FileDescriptorProto>, done: &mut HashSet<String>, out: &mut Vec<prost_types::FileDescriptorProto>) {
        if !done.insert(name.to_string()) {
            return;
        }
        let Some(file) = by_name.remove(name) else { return };
        for dep in &file.dependency {
            visit(dep, by_name, done, out);
        }
        out.push(file);
    }
    for n in names {
        visit(&n, &mut by_name, &mut done, &mut out);
    }
    out
}

/// File that defines a google.protobuf well-known type.
fn well_known_file(type_name: &str) -> Option<&'static str> {
    let name = type_name.strip_prefix(".google.protobuf.")?;
    Some(match name.split('.').next()? {
        "Timestamp" => "google/protobuf/timestamp.proto",
        "Duration" => "google/protobuf/duration.proto",
        "Any" => "google/protobuf/any.proto",
        "Empty" => "google/protobuf/empty.proto",
        "Struct" | "Value" | "ListValue" | "NullValue" => "google/protobuf/struct.proto",
        "FieldMask" => "google/protobuf/field_mask.proto",
        "DoubleValue" | "FloatValue" | "Int64Value" | "UInt64Value" | "Int32Value" | "UInt32Value" | "BoolValue" | "StringValue" | "BytesValue" => "google/protobuf/wrappers.proto",
        _ => return None,
    })
}

/// Some servers (e.g. ones whose reflection data comes from protobufjs) send relative type names
/// and no imports. Resolve every referenced type to the file that defines it, write the name fully
/// qualified, and add the missing imports, so the pool can be built.
fn add_implied_imports(files: &mut [prost_types::FileDescriptorProto]) {
    // Fully-qualified type name (".pkg.Outer.Inner") → defining file.
    fn index_messages(prefix: &str, msgs: &[prost_types::DescriptorProto], file: &str, out: &mut HashMap<String, String>) {
        for m in msgs {
            let name = format!("{prefix}.{}", m.name());
            out.insert(name.clone(), file.to_string());
            for e in &m.enum_type {
                out.insert(format!("{name}.{}", e.name()), file.to_string());
            }
            index_messages(&name, &m.nested_type, file, out);
        }
    }
    let mut defined: HashMap<String, String> = HashMap::new();
    for f in files.iter() {
        let prefix = if f.package().is_empty() { String::new() } else { format!(".{}", f.package()) };
        index_messages(&prefix, &f.message_type, f.name(), &mut defined);
        for e in &f.enum_type {
            defined.insert(format!("{prefix}.{}", e.name()), f.name().to_string());
        }
    }
    // protoc-style lookup: innermost scope first, then outwards, then absolute.
    let resolve = |scope: &str, name: &str| -> Option<String> {
        if name.starts_with('.') {
            return defined.contains_key(name).then(|| name.to_string()).or_else(|| well_known_file(name).map(|_| name.to_string()));
        }
        let mut s = scope.to_string();
        loop {
            let candidate = format!("{s}.{name}");
            if defined.contains_key(&candidate) {
                return Some(candidate);
            }
            match s.rfind('.') {
                Some(i) => s.truncate(i),
                None => break,
            }
        }
        let absolute = format!(".{name}");
        (defined.contains_key(&absolute) || well_known_file(&absolute).is_some()).then_some(absolute)
    };
    fn fix_message(scope: &str, m: &mut prost_types::DescriptorProto, resolve: &dyn Fn(&str, &str) -> Option<String>, used: &mut HashSet<String>) {
        let inner = format!("{scope}.{}", m.name());
        for f in &mut m.field {
            if let Some(t) = f.type_name.clone() {
                if let Some(full) = resolve(&inner, &t) {
                    used.insert(full.clone());
                    f.type_name = Some(full);
                }
            }
        }
        for n in &mut m.nested_type {
            fix_message(&inner, n, resolve, used);
        }
    }
    let mut wanted: Vec<HashSet<String>> = Vec::new();
    for f in files.iter_mut() {
        let scope = if f.package().is_empty() { String::new() } else { format!(".{}", f.package()) };
        let mut used = HashSet::new();
        for m in &mut f.message_type {
            fix_message(&scope, m, &resolve, &mut used);
        }
        for svc in &mut f.service {
            for m in &mut svc.method {
                for t in [&mut m.input_type, &mut m.output_type] {
                    if let Some(name) = t.clone() {
                        if let Some(full) = resolve(&scope, &name) {
                            used.insert(full.clone());
                            *t = Some(full);
                        }
                    }
                }
            }
        }
        wanted.push(used);
    }
    for (f, used) in files.iter_mut().zip(wanted) {
        for full in used {
            let dep = defined.get(&full).cloned().or_else(|| well_known_file(&full).map(str::to_string));
            if let Some(dep) = dep {
                if dep != f.name() && !f.dependency.contains(&dep) {
                    f.dependency.push(dep);
                }
            }
        }
    }
}

/// Google's well-known types (timestamp, duration, struct, …) that the server did not send.
fn add_missing_well_known(files: &mut Vec<prost_types::FileDescriptorProto>) {
    add_implied_imports(files);
    let have: HashSet<String> = files.iter().map(|f| f.name().to_string()).collect();
    let missing: Vec<String> = files.iter().flat_map(|f| f.dependency.clone()).filter(|d| d.starts_with("google/protobuf/") && !have.contains(d)).collect::<HashSet<_>>().into_iter().collect();
    if missing.is_empty() {
        return;
    }
    let mut compiler = protox::Compiler::with_file_resolver(protox::file::GoogleFileResolver::new());
    compiler.include_imports(true);
    for name in &missing {
        let _ = compiler.open_file(name);
    }
    for f in compiler.file_descriptor_set().file {
        if !have.contains(f.name()) {
            files.push(f);
        }
    }
}

/// Schema through server reflection (v1, then v1alpha for older servers).
pub async fn pool_from_reflection(channel: Channel, timeout: Duration) -> AppResult<DescriptorPool> {
    let mut files = match reflect_v1(channel.clone(), timeout).await {
        Ok(f) => f,
        Err(s) if s.code() == Code::Unimplemented => reflect_v1alpha(channel, timeout).await.map_err(|s| reflection_error(&s))?,
        Err(s) => return Err(reflection_error(&s)),
    };
    add_missing_well_known(&mut files);
    let mut pool = DescriptorPool::new();
    pool.add_file_descriptor_protos(sorted_files(files)).map_err(|e| AppError::InvalidRequest(format!("The server's reflection data is invalid: {e}")))?;
    Ok(pool)
}

fn reflection_error(s: &Status) -> AppError {
    if s.code() == Code::Unimplemented {
        AppError::InvalidRequest("The server does not support reflection; import its .proto files instead".into())
    } else {
        AppError::InvalidRequest(format!("Reflection failed: {} ({})", s.message(), code_name(s.code())))
    }
}

// ---------- codec ----------

/// Encodes any `DynamicMessage`; decodes into the method's output type.
pub struct DynamicCodec(MessageDescriptor);

pub struct DynEncoder;
pub struct DynDecoder(MessageDescriptor);

impl Encoder for DynEncoder {
    type Item = DynamicMessage;
    type Error = Status;
    fn encode(&mut self, item: DynamicMessage, dst: &mut EncodeBuf<'_>) -> Result<(), Status> {
        item.encode(dst).map_err(|e| Status::internal(format!("encode: {e}")))
    }
}

impl Decoder for DynDecoder {
    type Item = DynamicMessage;
    type Error = Status;
    fn decode(&mut self, src: &mut DecodeBuf<'_>) -> Result<Option<DynamicMessage>, Status> {
        DynamicMessage::decode(self.0.clone(), src).map(Some).map_err(|e| Status::internal(format!("The response does not match {}: {e}", self.0.full_name())))
    }
}

impl Codec for DynamicCodec {
    type Encode = DynamicMessage;
    type Decode = DynamicMessage;
    type Encoder = DynEncoder;
    type Decoder = DynDecoder;
    fn encoder(&mut self) -> DynEncoder {
        DynEncoder
    }
    fn decoder(&mut self) -> DynDecoder {
        DynDecoder(self.0.clone())
    }
}

// ---------- call ----------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcCall {
    pub request_id: String,
    pub url: String,
    /// Fully-qualified service name, e.g. `shop.v1.Orders`.
    pub service: String,
    pub method: String,
    /// JSON messages: one for unary/server-streaming, any number for client/bidi streaming.
    pub messages: Vec<String>,
    #[serde(default)]
    pub metadata: Vec<(String, String)>,
    /// .proto files; empty means server reflection.
    #[serde(default)]
    pub proto_files: Vec<String>,
    #[serde(default)]
    pub import_paths: Vec<String>,
    /// .proto files by content (used when there are no paths).
    #[serde(default)]
    pub proto_sources: Vec<ProtoSource>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub tls: Option<TlsOptions>,
    #[serde(default)]
    pub verify_ssl: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrpcResult {
    pub code: i32,
    pub code_name: String,
    pub status_message: String,
    /// Response headers and trailers.
    pub metadata: Vec<(String, String)>,
    pub responses: Vec<String>,
    pub time_ms: u64,
}

pub fn code_name(c: Code) -> String {
    match c {
        Code::Ok => "OK",
        Code::Cancelled => "CANCELLED",
        Code::Unknown => "UNKNOWN",
        Code::InvalidArgument => "INVALID_ARGUMENT",
        Code::DeadlineExceeded => "DEADLINE_EXCEEDED",
        Code::NotFound => "NOT_FOUND",
        Code::AlreadyExists => "ALREADY_EXISTS",
        Code::PermissionDenied => "PERMISSION_DENIED",
        Code::ResourceExhausted => "RESOURCE_EXHAUSTED",
        Code::FailedPrecondition => "FAILED_PRECONDITION",
        Code::Aborted => "ABORTED",
        Code::OutOfRange => "OUT_OF_RANGE",
        Code::Unimplemented => "UNIMPLEMENTED",
        Code::Internal => "INTERNAL",
        Code::Unavailable => "UNAVAILABLE",
        Code::DataLoss => "DATA_LOSS",
        Code::Unauthenticated => "UNAUTHENTICATED",
    }
    .to_string()
}

fn metadata_pairs(m: &MetadataMap) -> Vec<(String, String)> {
    use base64::Engine;
    m.iter()
        .map(|kv| match kv {
            KeyAndValueRef::Ascii(k, v) => (k.to_string(), v.to_str().unwrap_or_default().to_string()),
            KeyAndValueRef::Binary(k, v) => (k.to_string(), base64::engine::general_purpose::STANDARD.encode(v.to_bytes().unwrap_or_default())),
        })
        .collect()
}

fn apply_metadata(req: &mut MetadataMap, pairs: &[(String, String)]) -> AppResult<()> {
    for (k, v) in pairs {
        let key = k.trim().to_ascii_lowercase();
        if key.is_empty() {
            continue;
        }
        if key.ends_with("-bin") {
            let name = BinaryMetadataKey::from_str(&key).map_err(|_| AppError::InvalidRequest(format!("Invalid metadata key {k:?}")))?;
            req.append_bin(name, BinaryMetadataValue::from_bytes(v.as_bytes()));
        } else {
            let name = AsciiMetadataKey::from_str(&key).map_err(|_| AppError::InvalidRequest(format!("Invalid metadata key {k:?}")))?;
            let value = AsciiMetadataValue::from_str(v).map_err(|_| AppError::InvalidRequest(format!("Metadata {k} must be ASCII; use a -bin key for binary values")))?;
            req.append(name, value);
        }
    }
    Ok(())
}

/// Response message as pretty proto3 JSON (all fields).
pub fn message_json(m: &DynamicMessage) -> String {
    to_json(m)
}

fn to_json(m: &DynamicMessage) -> String {
    let opts = SerializeOptions::new().skip_default_fields(false);
    m.serialize_with_options(serde_json::value::Serializer, &opts).ok().and_then(|v| serde_json::to_string_pretty(&v).ok()).unwrap_or_else(|| "{}".into())
}

pub fn find_method(pool: &DescriptorPool, service: &str, method: &str) -> AppResult<MethodDescriptor> {
    let svc = pool
        .get_service_by_name(service)
        .or_else(|| pool.services().find(|s| s.name() == service))
        .ok_or_else(|| AppError::InvalidRequest(format!("Service {service} is not in the schema")))?;
    let found = svc.methods().find(|m| m.name() == method);
    found.ok_or_else(|| AppError::InvalidRequest(format!("Method {method} is not in {}", svc.full_name())))
}

pub fn parse_messages(desc: &MessageDescriptor, messages: &[String]) -> AppResult<Vec<DynamicMessage>> {
    messages
        .iter()
        .enumerate()
        .map(|(i, text)| {
            let text = if text.trim().is_empty() { "{}" } else { text.as_str() };
            let mut de = serde_json::Deserializer::from_str(text);
            DynamicMessage::deserialize(desc.clone(), &mut de).map_err(|e| AppError::InvalidRequest(format!("Message {} does not match {}: {e}", i + 1, desc.full_name())))
        })
        .collect()
}

/// Runs one call. `on_message` sees each response as it arrives (JSON).
pub async fn invoke(channel: Channel, method: &MethodDescriptor, call: &GrpcCall, cancel: CancellationToken, mut on_message: impl FnMut(&str)) -> AppResult<GrpcResult> {
    let started = Instant::now();
    let timeout = Duration::from_millis(call.timeout_ms.unwrap_or(30_000).max(1));
    let messages = parse_messages(&method.input(), &call.messages)?;
    if !method.is_client_streaming() && messages.len() != 1 {
        return Err(AppError::InvalidRequest(format!("{} takes exactly one message", method.name())));
    }
    let path = tonic::codegen::http::uri::PathAndQuery::from_str(&format!("/{}/{}", method.parent_service().full_name(), method.name())).map_err(|e| AppError::InvalidRequest(e.to_string()))?;
    let mut grpc = tonic::client::Grpc::new(channel);
    grpc.ready().await.map_err(|e| AppError::Network { code: crate::error::NetworkCode::Other, message: format!("Channel not ready: {e}") })?;
    let codec = DynamicCodec(method.output());

    let mut responses = Vec::new();
    let mut header_meta = Vec::new();
    let finish = |status: Option<&Status>, header_meta: Vec<(String, String)>, responses: Vec<String>| {
        let (code, msg, mut meta) = match status {
            Some(s) => (s.code(), s.message().to_string(), metadata_pairs(s.metadata())),
            None => (Code::Ok, String::new(), Vec::new()),
        };
        let mut all = header_meta;
        all.append(&mut meta);
        GrpcResult { code: code as i32, code_name: code_name(code), status_message: msg, metadata: all, responses, time_ms: started.elapsed().as_millis() as u64 }
    };

    let run = async {
        let mut push = |m: &DynamicMessage, responses: &mut Vec<String>| {
            let json = to_json(m);
            on_message(&json);
            if responses.len() < MAX_RESPONSES {
                responses.push(json);
            }
        };
        let result: Result<(), Status> = async {
            if method.is_client_streaming() {
                let mut req = tonic::Request::new(tokio_stream::iter(messages));
                req.set_timeout(timeout);
                apply_metadata(req.metadata_mut(), &call.metadata).map_err(|e| Status::invalid_argument(e.to_string()))?;
                if method.is_server_streaming() {
                    let resp = grpc.streaming(req, path, codec).await?;
                    header_meta = metadata_pairs(resp.metadata());
                    let mut stream = resp.into_inner();
                    while let Some(m) = stream.message().await? {
                        push(&m, &mut responses);
                    }
                    if let Some(t) = stream.trailers().await? {
                        header_meta.extend(metadata_pairs(&t));
                    }
                } else {
                    let resp = grpc.client_streaming(req, path, codec).await?;
                    header_meta = metadata_pairs(resp.metadata());
                    push(resp.get_ref(), &mut responses);
                }
            } else {
                let first = messages.into_iter().next().unwrap_or_else(|| DynamicMessage::new(method.input()));
                let mut req = tonic::Request::new(first);
                req.set_timeout(timeout);
                apply_metadata(req.metadata_mut(), &call.metadata).map_err(|e| Status::invalid_argument(e.to_string()))?;
                if method.is_server_streaming() {
                    let resp = grpc.server_streaming(req, path, codec).await?;
                    header_meta = metadata_pairs(resp.metadata());
                    let mut stream = resp.into_inner();
                    while let Some(m) = stream.message().await? {
                        push(&m, &mut responses);
                    }
                    if let Some(t) = stream.trailers().await? {
                        header_meta.extend(metadata_pairs(&t));
                    }
                } else {
                    let resp = grpc.unary(req, path, codec).await?;
                    header_meta = metadata_pairs(resp.metadata());
                    push(resp.get_ref(), &mut responses);
                }
            }
            Ok(())
        }
        .await;
        result
    };
    tokio::select! {
        _ = cancel.cancelled() => Err(AppError::Cancelled),
        r = tokio::time::timeout(timeout + Duration::from_secs(1), run) => match r {
            Err(_) => Err(AppError::Timeout(timeout.as_millis() as u64)),
            Ok(Ok(())) => Ok(finish(None, header_meta, responses)),
            Ok(Err(status)) => Ok(finish(Some(&status), header_meta, responses)),
        },
    }
}

// ---------- interactive streams ----------

/// Events of an interactive (client or bidi streaming) call, in order.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StreamEvent {
    /// The call is set up: messages can be sent now.
    Opened,
    /// Response headers arrived.
    Headers { metadata: Vec<(String, String)> },
    Message { json: String },
    /// The call finished (status from the server).
    End { result: GrpcResult },
}

/// Runs a client/bidi streaming call whose request messages come from `rx` (send while it runs;
/// dropping the sender ends the request stream). Events go to `emit`.
pub async fn stream_session(
    channel: Channel,
    method: &MethodDescriptor,
    call: &GrpcCall,
    rx: tokio::sync::mpsc::Receiver<DynamicMessage>,
    cancel: CancellationToken,
    mut emit: impl FnMut(StreamEvent),
) -> AppResult<()> {
    let started = Instant::now();
    if !method.is_client_streaming() {
        return Err(AppError::InvalidRequest(format!("{} is not a client or bidi streaming method", method.name())));
    }
    let path = tonic::codegen::http::uri::PathAndQuery::from_str(&format!("/{}/{}", method.parent_service().full_name(), method.name())).map_err(|e| AppError::InvalidRequest(e.to_string()))?;
    let mut grpc = tonic::client::Grpc::new(channel);
    grpc.ready().await.map_err(|e| AppError::Network { code: crate::error::NetworkCode::Other, message: format!("Channel not ready: {e}") })?;
    let codec = DynamicCodec(method.output());
    let mut req = tonic::Request::new(tokio_stream::wrappers::ReceiverStream::new(rx));
    if let Some(ms) = call.timeout_ms {
        req.set_timeout(Duration::from_millis(ms.max(1)));
    }
    apply_metadata(req.metadata_mut(), &call.metadata)?;
    let mut responses = Vec::new();
    let mut meta = Vec::new();
    let run = async {
        let result: Result<(), Status> = async {
            if method.is_server_streaming() {
                let resp = grpc.streaming(req, path, codec).await?;
                meta = metadata_pairs(resp.metadata());
                emit(StreamEvent::Headers { metadata: meta.clone() });
                let mut stream = resp.into_inner();
                while let Some(m) = stream.message().await? {
                    let json = to_json(&m);
                    emit(StreamEvent::Message { json: json.clone() });
                    if responses.len() < MAX_RESPONSES {
                        responses.push(json);
                    }
                }
                if let Some(t) = stream.trailers().await? {
                    meta.extend(metadata_pairs(&t));
                }
            } else {
                let resp = grpc.client_streaming(req, path, codec).await?;
                meta = metadata_pairs(resp.metadata());
                emit(StreamEvent::Headers { metadata: meta.clone() });
                let json = to_json(resp.get_ref());
                emit(StreamEvent::Message { json: json.clone() });
                responses.push(json);
            }
            Ok(())
        }
        .await;
        result
    };
    let status = tokio::select! {
        _ = cancel.cancelled() => return Err(AppError::Cancelled),
        r = run => r.err(),
    };
    let (code, msg, mut trailer) = match &status {
        Some(s) => (s.code(), s.message().to_string(), metadata_pairs(s.metadata())),
        None => (Code::Ok, String::new(), Vec::new()),
    };
    meta.append(&mut trailer);
    emit(StreamEvent::End { result: GrpcResult { code: code as i32, code_name: code_name(code), status_message: msg, metadata: meta, responses, time_ms: started.elapsed().as_millis() as u64 } });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::convert::Infallible;
    use std::pin::Pin;
    use std::task::{Context, Poll};
    use tokio_stream::{Stream, StreamExt};
    use tonic::codegen::{http, BoxFuture};
    use tonic::server::{ClientStreamingService, NamedService, ServerStreamingService, StreamingService, UnaryService};
    use tonic::{Request, Response, Streaming};

    const PROTO: &str = r#"
syntax = "proto3";
package test.v1;
import "google/protobuf/timestamp.proto";
message SayRequest { string name = 1; int32 times = 2; Inner inner = 3; }
message Inner { bool flag = 1; }
message SayReply { string text = 1; int64 n = 2; google.protobuf.Timestamp at = 3; }
service Echo {
  rpc Say(SayRequest) returns (SayReply);
  rpc Count(SayRequest) returns (stream SayReply);
  rpc Collect(stream SayRequest) returns (SayReply);
  rpc Chat(stream SayRequest) returns (stream SayReply);
}
"#;

    fn proto_file() -> (String, DescriptorPool) {
        // One folder per call: tests run in parallel, and rewriting a shared file lets another test read it half-written.
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("pigeon-grpc-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("echo.proto");
        std::fs::write(&path, PROTO).unwrap();
        let p = path.to_string_lossy().into_owned();
        let pool = pool_from_protos(std::slice::from_ref(&p), &[]).unwrap();
        (p, pool)
    }

    fn reply(pool: &DescriptorPool, text: String, n: i64) -> DynamicMessage {
        let desc = pool.get_message_by_name("test.v1.SayReply").unwrap();
        let mut m = DynamicMessage::new(desc);
        m.set_field_by_name("text", prost_reflect::Value::String(text));
        m.set_field_by_name("n", prost_reflect::Value::I64(n));
        m
    }
    fn name_of(m: &DynamicMessage) -> String {
        m.get_field_by_name("name").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
    }
    fn times_of(m: &DynamicMessage) -> i32 {
        m.get_field_by_name("times").and_then(|v| v.as_i32()).unwrap_or(0)
    }

    type Out = Pin<Box<dyn Stream<Item = Result<DynamicMessage, Status>> + Send>>;

    #[derive(Clone)]
    struct Echo(DescriptorPool);
    impl NamedService for Echo {
        const NAME: &'static str = "test.v1.Echo";
    }
    struct Say(DescriptorPool);
    impl UnaryService<DynamicMessage> for Say {
        type Response = DynamicMessage;
        type Future = BoxFuture<Response<DynamicMessage>, Status>;
        fn call(&mut self, req: Request<DynamicMessage>) -> Self::Future {
            let pool = self.0.clone();
            Box::pin(async move {
                let token = req.metadata().get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                let name = name_of(req.get_ref());
                if name == "missing" {
                    return Err(Status::not_found("no such name"));
                }
                let mut resp = Response::new(reply(&pool, format!("hello {name} {token}"), 1));
                resp.metadata_mut().insert("x-served-by", "test".parse().unwrap());
                Ok(resp)
            })
        }
    }
    struct Count(DescriptorPool);
    impl ServerStreamingService<DynamicMessage> for Count {
        type Response = DynamicMessage;
        type ResponseStream = Out;
        type Future = BoxFuture<Response<Out>, Status>;
        fn call(&mut self, req: Request<DynamicMessage>) -> Self::Future {
            let pool = self.0.clone();
            Box::pin(async move {
                let n = times_of(req.get_ref());
                let items: Vec<Result<DynamicMessage, Status>> = (1..=n).map(|i| Ok(reply(&pool, format!("#{i}"), i64::from(i)))).collect();
                Ok(Response::new(Box::pin(tokio_stream::iter(items)) as Out))
            })
        }
    }
    struct Collect(DescriptorPool);
    impl ClientStreamingService<DynamicMessage> for Collect {
        type Response = DynamicMessage;
        type Future = BoxFuture<Response<DynamicMessage>, Status>;
        fn call(&mut self, req: Request<Streaming<DynamicMessage>>) -> Self::Future {
            let pool = self.0.clone();
            Box::pin(async move {
                let mut s = req.into_inner();
                let mut names = Vec::new();
                while let Some(m) = s.message().await? {
                    names.push(name_of(&m));
                }
                Ok(Response::new(reply(&pool, names.join(","), names.len() as i64)))
            })
        }
    }
    struct Chat(DescriptorPool);
    impl StreamingService<DynamicMessage> for Chat {
        type Response = DynamicMessage;
        type ResponseStream = Out;
        type Future = BoxFuture<Response<Out>, Status>;
        fn call(&mut self, req: Request<Streaming<DynamicMessage>>) -> Self::Future {
            let pool = self.0.clone();
            Box::pin(async move {
                let s = req.into_inner().map(move |m| m.map(|m| reply(&pool, format!("re: {}", name_of(&m)), 0)));
                Ok(Response::new(Box::pin(s) as Out))
            })
        }
    }

    impl<B> tonic::codegen::Service<http::Request<B>> for Echo
    where
        B: tonic::codegen::Body + Send + 'static,
        B::Error: Into<tonic::codegen::StdError> + Send + 'static,
    {
        type Response = http::Response<tonic::body::Body>;
        type Error = Infallible;
        type Future = BoxFuture<Self::Response, Self::Error>;
        fn poll_ready(&mut self, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
        fn call(&mut self, req: http::Request<B>) -> Self::Future {
            let pool = self.0.clone();
            Box::pin(async move {
                let input = pool.get_message_by_name("test.v1.SayRequest").unwrap();
                let mut g = tonic::server::Grpc::new(DynamicCodec(input));
                let resp = match req.uri().path() {
                    "/test.v1.Echo/Say" => g.unary(Say(pool), req).await,
                    "/test.v1.Echo/Count" => g.server_streaming(Count(pool), req).await,
                    "/test.v1.Echo/Collect" => g.client_streaming(Collect(pool), req).await,
                    "/test.v1.Echo/Chat" => g.streaming(Chat(pool), req).await,
                    _ => Status::unimplemented("nope").into_http(),
                };
                Ok(resp)
            })
        }
    }

    async fn start_server(with_reflection: bool) -> (String, DescriptorPool, String) {
        start_server_with(with_reflection, true).await
    }

    /// `with_well_known`: whether reflection also serves google/protobuf/*.proto (some servers don't).
    async fn start_server_with(with_reflection: bool, with_well_known: bool) -> (String, DescriptorPool, String) {
        let (proto, pool) = proto_file();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let fds = if with_well_known {
            pool.encode_to_vec()
        } else {
            // Like some Node servers: no google/protobuf files and no imports for them either.
            let file = pool
                .file_descriptor_protos()
                .filter(|f| !f.name().starts_with("google/"))
                .cloned()
                .map(|mut f| {
                    f.dependency.retain(|d| !d.starts_with("google/"));
                    f
                })
                .collect();
            prost_types::FileDescriptorSet { file }.encode_to_vec()
        };
        let echo = Echo(pool.clone());
        tokio::spawn(async move {
            let mut builder = tonic::transport::Server::builder();
            let router = if with_reflection {
                let reflection = tonic_reflection::server::Builder::configure().register_encoded_file_descriptor_set(&fds).build_v1().unwrap();
                builder.add_service(reflection).add_service(echo)
            } else {
                builder.add_service(echo)
            };
            router.serve_with_incoming(tokio_stream::wrappers::TcpListenerStream::new(listener)).await.unwrap();
        });
        (format!("grpc://{addr}"), pool, proto)
    }

    fn call(url: &str, method: &str, messages: &[&str]) -> GrpcCall {
        GrpcCall {
            request_id: "t".into(),
            url: url.into(),
            service: "test.v1.Echo".into(),
            method: method.into(),
            messages: messages.iter().map(|s| s.to_string()).collect(),
            metadata: vec![("Authorization".into(), "Bearer t0k".into())],
            proto_files: vec![],
            import_paths: vec![],
            proto_sources: vec![],
            timeout_ms: Some(5000),
            tls: None,
            verify_ssl: None,
        }
    }

    async fn run(url: &str, pool: &DescriptorPool, method: &str, messages: &[&str]) -> (GrpcResult, Vec<String>) {
        let m = find_method(pool, "test.v1.Echo", method).unwrap();
        let channel = connect(url, None, true, Duration::from_secs(5)).await.unwrap();
        let mut seen = Vec::new();
        let r = invoke(channel, &m, &call(url, method, messages), CancellationToken::new(), |j| seen.push(j.to_string())).await.unwrap();
        (r, seen)
    }

    /// What protobufjs-based servers send: relative type names, no imports, odd file names.
    #[test]
    fn flattened_reflection_data_is_repaired() {
        use prost_types::{field_descriptor_proto::Type, DescriptorProto, FieldDescriptorProto, FileDescriptorProto, MethodDescriptorProto, ServiceDescriptorProto};
        let field = |name: &str, n: i32, ty: Type, type_name: Option<&str>| FieldDescriptorProto {
            name: Some(name.into()),
            number: Some(n),
            r#type: Some(ty as i32),
            type_name: type_name.map(str::to_string),
            label: Some(1),
            ..Default::default()
        };
        let app = FileDescriptorProto {
            name: Some("test_v1.proto".into()),
            package: Some("test.v1".into()),
            syntax: Some("proto3".into()),
            message_type: vec![
                DescriptorProto { name: Some("Req".into()), field: vec![field("inner", 1, Type::Message, Some("Inner")), field("at", 2, Type::Message, Some("google.protobuf.Timestamp"))], ..Default::default() },
                DescriptorProto { name: Some("Inner".into()), field: vec![field("flag", 1, Type::Bool, None)], ..Default::default() },
            ],
            service: vec![ServiceDescriptorProto { name: Some("Svc".into()), method: vec![MethodDescriptorProto { name: Some("Do".into()), input_type: Some("Req".into()), output_type: Some("Inner".into()), ..Default::default() }], ..Default::default() }],
            ..Default::default()
        };
        let wkt = FileDescriptorProto {
            name: Some("google_protobuf.proto".into()),
            package: Some("google.protobuf".into()),
            syntax: Some("proto3".into()),
            message_type: vec![DescriptorProto { name: Some("Timestamp".into()), field: vec![field("seconds", 1, Type::Int64, None), field("nanos", 2, Type::Int32, None)], ..Default::default() }],
            ..Default::default()
        };
        for files in [vec![app.clone(), wkt], vec![app]] {
            let mut files = files;
            add_missing_well_known(&mut files);
            let mut pool = DescriptorPool::new();
            pool.add_file_descriptor_protos(sorted_files(files)).unwrap();
            let m = find_method(&pool, "test.v1.Svc", "Do").unwrap();
            assert_eq!(m.input().full_name(), "test.v1.Req");
            assert!(template_for(&m.input()).contains("\"inner\""));
        }
    }

    #[test]
    fn sources_compile_with_imports_between_them() {
        let sources = vec![
            ProtoSource { name: "api.proto".into(), content: "syntax = \"proto3\"; package a; import \"types.proto\"; import \"google/protobuf/empty.proto\"; service S { rpc Get(T) returns (google.protobuf.Empty); }".into() },
            ProtoSource { name: "dir/types.proto".into(), content: "syntax = \"proto3\"; package a; message T { string id = 1; }".into() },
        ];
        let pool = pool_from_sources(&sources).unwrap();
        assert_eq!(find_method(&pool, "a.S", "Get").unwrap().input().full_name(), "a.T");
        let err = pool_from_sources(&sources[..1]).unwrap_err().to_string();
        assert!(err.contains("types.proto"), "{err}");
    }

    #[test]
    fn targets() {
        assert_eq!(parse_target("grpc://localhost:50051").unwrap(), ("http://localhost:50051".into(), false));
        assert_eq!(parse_target("grpcs://api.test").unwrap(), ("https://api.test:443".into(), true));
        assert_eq!(parse_target("127.0.0.1:9000/x").unwrap(), ("http://127.0.0.1:9000".into(), false));
        assert!(parse_target("grpc://").is_err());
    }

    #[tokio::test]
    async fn reflection_lists_services_and_templates() {
        let (url, _pool, _) = start_server(true).await;
        let channel = connect(&url, None, true, Duration::from_secs(5)).await.unwrap();
        let pool = pool_from_reflection(channel, Duration::from_secs(5)).await.unwrap();
        let services = describe(&pool);
        assert_eq!(services.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["test.v1.Echo"]);
        let methods: Vec<_> = services[0].methods.iter().map(|m| (m.name.as_str(), m.client_streaming, m.server_streaming)).collect();
        assert_eq!(methods, [("Say", false, false), ("Count", false, true), ("Collect", true, false), ("Chat", true, true)]);
        let tpl: serde_json::Value = serde_json::from_str(&services[0].methods[0].template).unwrap();
        assert_eq!(tpl, serde_json::json!({ "name": "", "times": 0, "inner": { "flag": false } }));
    }

    #[tokio::test]
    async fn reflection_without_well_known_types_still_works() {
        let (url, _pool, _) = start_server_with(true, false).await;
        let channel = connect(&url, None, true, Duration::from_secs(5)).await.unwrap();
        let pool = pool_from_reflection(channel, Duration::from_secs(5)).await.unwrap();
        assert_eq!(describe(&pool)[0].name, "test.v1.Echo");
        assert!(pool.get_message_by_name("google.protobuf.Timestamp").is_some());
    }

    #[tokio::test]
    async fn reflection_unsupported_is_explained() {
        let (url, _pool, _) = start_server(false).await;
        let channel = connect(&url, None, true, Duration::from_secs(5)).await.unwrap();
        let err = pool_from_reflection(channel, Duration::from_secs(5)).await.unwrap_err().to_string();
        assert!(err.contains("does not support reflection"), "{err}");
    }

    #[tokio::test]
    async fn all_call_types() {
        let (url, pool, _) = start_server(true).await;
        let (r, _) = run(&url, &pool, "Say", &[r#"{"name":"ada"}"#]).await;
        assert_eq!((r.code, r.code_name.as_str()), (0, "OK"));
        let body: serde_json::Value = serde_json::from_str(&r.responses[0]).unwrap();
        assert_eq!(body["text"], "hello ada Bearer t0k");
        assert_eq!(body["n"], "1", "int64 as a JSON string (proto3 JSON mapping)");
        assert!(r.metadata.contains(&("x-served-by".into(), "test".into())));

        let (r, seen) = run(&url, &pool, "Count", &[r#"{"times":3}"#]).await;
        assert_eq!(r.responses.len(), 3);
        assert_eq!(seen.len(), 3);
        let (r, _) = run(&url, &pool, "Collect", &[r#"{"name":"a"}"#, r#"{"name":"b"}"#]).await;
        assert!(r.responses[0].contains("\"a,b\""));
        let (r, _) = run(&url, &pool, "Chat", &[r#"{"name":"x"}"#, r#"{"name":"y"}"#]).await;
        assert_eq!(r.responses.len(), 2);
        assert!(r.responses[1].contains("re: y"));

        let (r, _) = run(&url, &pool, "Say", &[r#"{"name":"missing"}"#]).await;
        assert_eq!((r.code, r.code_name.as_str(), r.status_message.as_str()), (5, "NOT_FOUND", "no such name"));
        assert!(r.responses.is_empty());
    }

    #[tokio::test]
    async fn bad_input_is_reported() {
        let (url, pool, _) = start_server(true).await;
        let m = find_method(&pool, "test.v1.Echo", "Say").unwrap();
        let channel = connect(&url, None, true, Duration::from_secs(5)).await.unwrap();
        let err = invoke(channel.clone(), &m, &call(&url, "Say", &[r#"{"nope":1}"#]), CancellationToken::new(), |_| {}).await.unwrap_err().to_string();
        assert!(err.contains("does not match test.v1.SayRequest"), "{err}");
        let err = invoke(channel, &m, &call(&url, "Say", &["{}", "{}"]), CancellationToken::new(), |_| {}).await.unwrap_err().to_string();
        assert!(err.contains("exactly one message"), "{err}");
        assert!(find_method(&pool, "test.v1.Echo", "Nope").is_err());
        assert!(connect("grpc://127.0.0.1:1", None, true, Duration::from_secs(2)).await.unwrap_err().to_string().contains("Cannot connect"));
        assert!(pool_from_protos(&["/etc/hosts".into()], &[]).unwrap_err().to_string().contains("not a .proto file"));
    }

    #[tokio::test]
    async fn interactive_bidi_stream() {
        let (url, pool, _) = start_server(true).await;
        let m = find_method(&pool, "test.v1.Echo", "Chat").unwrap();
        let channel = connect(&url, None, true, Duration::from_secs(5)).await.unwrap();
        let (tx, rx) = tokio::sync::mpsc::channel(16);
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = events.clone();
        let c = call(&url, "Chat", &[]);
        let task = tokio::spawn(async move { stream_session(channel, &m, &c, rx, CancellationToken::new(), move |e| sink.lock().unwrap().push(e)).await });
        let input = pool.get_message_by_name("test.v1.SayRequest").unwrap();
        for name in ["one", "two"] {
            let msg = parse_messages(&input, &[format!(r#"{{"name":"{name}"}}"#)]).unwrap().remove(0);
            tx.send(msg).await.unwrap();
            // Each reply arrives before the stream is closed: the call is really interactive.
            for _ in 0..50 {
                if events.lock().unwrap().iter().filter(|e| matches!(e, StreamEvent::Message { .. })).count() >= if name == "one" { 1 } else { 2 } {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        assert_eq!(events.lock().unwrap().iter().filter(|e| matches!(e, StreamEvent::Message { .. })).count(), 2);
        drop(tx);
        task.await.unwrap().unwrap();
        let ev = events.lock().unwrap();
        assert!(matches!(ev.first(), Some(StreamEvent::Headers { .. })));
        match ev.last() {
            Some(StreamEvent::End { result }) => {
                assert_eq!(result.code_name, "OK");
                assert!(result.responses[1].contains("re: two"));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[tokio::test]
    async fn cancel_stops_the_call() {
        let (url, pool, _) = start_server(true).await;
        let m = find_method(&pool, "test.v1.Echo", "Chat").unwrap();
        let channel = connect(&url, None, true, Duration::from_secs(5)).await.unwrap();
        let token = CancellationToken::new();
        token.cancel();
        let err = invoke(channel, &m, &call(&url, "Chat", &["{}"]), token, |_| {}).await.unwrap_err();
        assert!(matches!(err, AppError::Cancelled));
    }
}
