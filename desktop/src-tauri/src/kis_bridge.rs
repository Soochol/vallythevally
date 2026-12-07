use crate::shell::NavigationPolicy;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    ACCESS_CONTROL_EXPOSE_HEADERS, ACCESS_CONTROL_MAX_AGE, CACHE_CONTROL, CONNECTION, CONTENT_TYPE,
    HeaderName, HeaderValue, ORIGIN, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY,
    SEC_WEBSOCKET_PROTOCOL, UPGRADE, VARY,
};
use http::{HeaderMap, Method, Request, Response, StatusCode};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use serde::Serialize;
use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, State, Url};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;
use tokio_tungstenite::{WebSocketStream, connect_async};

pub const REAL_REST_BASE: &str = "https://openapi.koreainvestment.com:9443";
pub const MOCK_REST_BASE: &str = "https://openapivts.koreainvestment.com:29443";
pub const REAL_WS_URL: &str = "ws://ops.koreainvestment.com:21000";
pub const MOCK_WS_URL: &str = "ws://ops.koreainvestment.com:31000";
pub const DEFAULT_VAULT_ORIGIN: &str = "https://vault.tikk.trading";
pub const TICKET_HEADER: &str = "x-tikk-bridge-ticket";
pub const WS_PROTOCOL_PREFIX: &str = "tikk-bridge.";

const REAL_REST_OVERRIDE: &str = "TIKK_DESKTOP_KIS_REAL_REST_URL";
const MOCK_REST_OVERRIDE: &str = "TIKK_DESKTOP_KIS_MOCK_REST_URL";
const REAL_WS_OVERRIDE: &str = "TIKK_DESKTOP_KIS_REAL_WS_URL";
const MOCK_WS_OVERRIDE: &str = "TIKK_DESKTOP_KIS_MOCK_WS_URL";

const TICKET_BYTES: usize = 32;
const MAX_REQUEST_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_RESPONSE_BODY_BYTES: usize = 8 * 1024 * 1024;
const UPSTREAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const PRIVATE_NETWORK_HEADER: &str = "access-control-allow-private-network";
const ALLOWED_CORS_METHODS: &str = "GET, POST, OPTIONS";
const ALLOWED_CORS_HEADERS: &str = "content-type, accept, authorization, appkey, appsecret, tr_id, tr_cont, custtype, hashkey, gt_uid, x-tikk-bridge-ticket";
const EXPOSED_CORS_HEADERS: &str = "content-type, tr_cont, tr_id, gt_uid";

const FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "content-type",
    "accept",
    "authorization",
    "appkey",
    "appsecret",
    "tr_id",
    "tr_cont",
    "custtype",
    "hashkey",
    "gt_uid",
];

const FORWARDED_RESPONSE_HEADERS: &[&str] = &["content-type", "tr_cont", "tr_id", "gt_uid"];

type LogSink = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KisEnv {
    Real,
    Mock,
}

impl KisEnv {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Real => "real",
            Self::Mock => "mock",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RestPrefix {
    Oauth2,
    Uapi,
}

impl RestPrefix {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Oauth2 => "/oauth2/",
            Self::Uapi => "/uapi/",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeRoute {
    Rest { env: KisEnv, prefix: RestPrefix, upstream_path: String },
    Ws { env: KisEnv },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeTargets {
    pub real_rest: String,
    pub mock_rest: String,
    pub real_ws: String,
    pub mock_ws: String,
}

impl BridgeTargets {
    pub fn production() -> Self {
        Self {
            real_rest: REAL_REST_BASE.to_string(),
            mock_rest: MOCK_REST_BASE.to_string(),
            real_ws: REAL_WS_URL.to_string(),
            mock_ws: MOCK_WS_URL.to_string(),
        }
    }

    pub fn resolve() -> Self {
        Self::from_overrides(
            std::env::var(REAL_REST_OVERRIDE).ok().as_deref(),
            std::env::var(MOCK_REST_OVERRIDE).ok().as_deref(),
            std::env::var(REAL_WS_OVERRIDE).ok().as_deref(),
            std::env::var(MOCK_WS_OVERRIDE).ok().as_deref(),
            cfg!(debug_assertions),
        )
    }

    pub fn from_overrides(
        real_rest: Option<&str>,
        mock_rest: Option<&str>,
        real_ws: Option<&str>,
        mock_ws: Option<&str>,
        allow_override: bool,
    ) -> Self {
        let defaults = Self::production();
        if !allow_override {
            return defaults;
        }
        Self {
            real_rest: pick_override(real_rest, &["http", "https"]).unwrap_or(defaults.real_rest),
            mock_rest: pick_override(mock_rest, &["http", "https"]).unwrap_or(defaults.mock_rest),
            real_ws: pick_override(real_ws, &["ws", "wss"]).unwrap_or(defaults.real_ws),
            mock_ws: pick_override(mock_ws, &["ws", "wss"]).unwrap_or(defaults.mock_ws),
        }
    }

    fn rest_base(&self, env: KisEnv) -> &str {
        match env {
            KisEnv::Real => &self.real_rest,
            KisEnv::Mock => &self.mock_rest,
        }
    }

    fn ws_url(&self, env: KisEnv) -> &str {
        match env {
            KisEnv::Real => &self.real_ws,
            KisEnv::Mock => &self.mock_ws,
        }
    }
}

fn pick_override(raw: Option<&str>, schemes: &[&str]) -> Option<String> {
    let trimmed = raw.map(str::trim).filter(|value| !value.is_empty())?;
    let parsed = Url::parse(trimmed).ok()?;
    if schemes.contains(&parsed.scheme()) && parsed.host_str().is_some() {
        Some(trimmed.trim_end_matches('/').to_string())
    } else {
        None
    }
}

pub fn parse_route(path: &str) -> Result<BridgeRoute, StatusCode> {
    if path == "/kis/real/ws" {
        return Ok(BridgeRoute::Ws { env: KisEnv::Real });
    }
    if path == "/kis/mock/ws" {
        return Ok(BridgeRoute::Ws { env: KisEnv::Mock });
    }
    let (env, rest) = if let Some(rest) = path.strip_prefix("/kis/real/rest") {
        (KisEnv::Real, rest)
    } else if let Some(rest) = path.strip_prefix("/kis/mock/rest") {
        (KisEnv::Mock, rest)
    } else {
        return Err(StatusCode::NOT_FOUND);
    };
    let prefix = validate_rest_subpath(rest)?;
    Ok(BridgeRoute::Rest { env, prefix, upstream_path: rest.to_string() })
}

fn validate_rest_subpath(path: &str) -> Result<RestPrefix, StatusCode> {
    if !is_safe_path(path) {
        return Err(StatusCode::FORBIDDEN);
    }
    if path.starts_with(RestPrefix::Oauth2.as_str()) {
        Ok(RestPrefix::Oauth2)
    } else if path.starts_with(RestPrefix::Uapi.as_str()) {
        Ok(RestPrefix::Uapi)
    } else {
        Err(StatusCode::FORBIDDEN)
    }
}

fn percent_decode_once(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn is_clean_path_pass(path: &str) -> bool {
    if !path.starts_with('/') || path.contains("//") || path.contains('\\') || path.contains('@') {
        return false;
    }
    if path.bytes().any(|byte| byte < 0x20 || byte == 0x7f || byte == b' ') {
        return false;
    }
    for segment in path.split('/') {
        if segment == "." || segment == ".." {
            return false;
        }
        for part in segment.split(';') {
            if part == "." || part == ".." {
                return false;
            }
        }
    }
    true
}

fn is_safe_path(path: &str) -> bool {
    if !is_clean_path_pass(path) {
        return false;
    }
    let mut current = path.to_string();
    for _ in 0..4 {
        let Some(decoded) = percent_decode_once(&current) else {
            return false;
        };
        if !is_clean_path_pass(&decoded) {
            return false;
        }
        if decoded == current {
            return true;
        }
        current = decoded;
    }
    false
}

pub fn extract_ws_ticket_protocol(headers: &HeaderMap, expected_ticket: &str) -> Option<String> {
    let expected = format!("{WS_PROTOCOL_PREFIX}{expected_ticket}");
    for header in headers.get_all(SEC_WEBSOCKET_PROTOCOL) {
        let Ok(raw) = header.to_str() else {
            continue;
        };
        for item in raw.split(',').map(str::trim) {
            if ct_eq(item.as_bytes(), expected.as_bytes()) {
                return Some(expected);
            }
        }
    }
    None
}

fn has_valid_rest_ticket(headers: &HeaderMap, expected_ticket: &str) -> bool {
    let mut values = headers.get_all(TICKET_HEADER).iter();
    let Some(first) = values.next() else {
        return false;
    };
    if values.next().is_some() {
        return false;
    }
    let Ok(value) = first.to_str() else {
        return false;
    };
    ct_eq(value.trim().as_bytes(), expected_ticket.as_bytes())
}

fn has_allowed_origin(headers: &HeaderMap, allowed_origin: &str) -> bool {
    let mut values = headers.get_all(ORIGIN).iter();
    let Some(first) = values.next() else {
        return false;
    };
    if values.next().is_some() {
        return false;
    }
    first.to_str().ok() == Some(allowed_origin)
}

fn ct_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn generate_ticket() -> Result<String, String> {
    let mut bytes = [0u8; TICKET_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("다리 입장권을 만들 수 없습니다: {error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn format_rest_log(env: KisEnv, prefix: RestPrefix, status: u16, elapsed_ms: u128) -> String {
    format!("[kis-bridge] rest {} {} status={} {}ms", env.as_str(), prefix.as_str(), status, elapsed_ms)
}

pub fn format_ws_log(env: KisEnv, event: &str, elapsed_ms: u128) -> String {
    format!("[kis-bridge] ws {} {} {}ms", env.as_str(), event, elapsed_ms)
}

fn is_forwarded_request_header(name: &HeaderName) -> bool {
    FORWARDED_REQUEST_HEADERS.contains(&name.as_str())
}

fn is_forwarded_response_header(name: &HeaderName) -> bool {
    FORWARDED_RESPONSE_HEADERS.contains(&name.as_str())
}

#[derive(Clone)]
pub struct KisBridgeHandle {
    port: u16,
    ticket: String,
}

impl KisBridgeHandle {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn ticket(&self) -> &str {
        &self.ticket
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pub version: String,
    pub kis_bridge_port: u16,
    pub kis_bridge_ticket: String,
}

#[tauri::command]
pub fn shell_info(app: AppHandle, bridge: State<'_, KisBridgeHandle>) -> ShellInfo {
    ShellInfo {
        version: app.package_info().version.to_string(),
        kis_bridge_port: bridge.port(),
        kis_bridge_ticket: bridge.ticket().to_string(),
    }
}

struct BridgeState {
    allowed_origin: String,
    ticket: String,
    targets: BridgeTargets,
    client: reqwest::Client,
    log: LogSink,
}

pub fn start_from_policy(policy: &NavigationPolicy) -> Result<KisBridgeHandle, String> {
    let allowed_origin = policy.vault_origin().unwrap_or(DEFAULT_VAULT_ORIGIN).to_string();
    let targets = BridgeTargets::resolve();
    let log: LogSink = Arc::new(|line| eprintln!("{line}"));
    tauri::async_runtime::block_on(start_with(allowed_origin, targets, log))
}

async fn start_with(allowed_origin: String, targets: BridgeTargets, log: LogSink) -> Result<KisBridgeHandle, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let ticket = generate_ticket()?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
        .timeout(UPSTREAM_REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("한투 다리 클라이언트를 만들 수 없습니다: {error}"))?;
    let listener = TcpListener::bind(SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0)))
        .await
        .map_err(|error| format!("한투 다리 리스너를 열 수 없습니다: {error}"))?;
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    let state = Arc::new(BridgeState { allowed_origin, ticket: ticket.clone(), targets, client, log });
    tauri::async_runtime::spawn(serve_loop(listener, state));
    Ok(KisBridgeHandle { port, ticket })
}

async fn serve_loop(listener: TcpListener, state: Arc<BridgeState>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            break;
        };
        let _ = stream.set_nodelay(true);
        let state = state.clone();
        tauri::async_runtime::spawn(async move {
            let io = TokioIo::new(stream);
            let service = service_fn(move |req| handle_http(req, state.clone()));
            let _ = http1::Builder::new().serve_connection(io, service).with_upgrades().await;
        });
    }
}

async fn handle_http(req: Request<Incoming>, state: Arc<BridgeState>) -> Result<Response<Full<Bytes>>, Infallible> {
    if !has_allowed_origin(req.headers(), &state.allowed_origin) {
        return Ok(plain_response(StatusCode::FORBIDDEN, "허용되지 않은 출처입니다", None));
    }
    let route = match parse_route(req.uri().path()) {
        Ok(route) => route,
        Err(status) => return Ok(plain_response(status, "허용되지 않은 경로입니다", Some(&state.allowed_origin))),
    };
    match route {
        BridgeRoute::Ws { env } => Ok(handle_ws_upgrade(req, env, state).await),
        BridgeRoute::Rest { env, prefix, upstream_path } => Ok(handle_rest(req, env, prefix, upstream_path, state).await),
    }
}

async fn handle_rest(
    req: Request<Incoming>,
    env: KisEnv,
    prefix: RestPrefix,
    upstream_path: String,
    state: Arc<BridgeState>,
) -> Response<Full<Bytes>> {
    let origin = state.allowed_origin.as_str();
    if req.method() == Method::OPTIONS {
        return preflight_response(origin);
    }
    if req.method() != Method::GET && req.method() != Method::POST {
        return plain_response(StatusCode::METHOD_NOT_ALLOWED, "허용되지 않은 메서드입니다", Some(origin));
    }
    if !has_valid_rest_ticket(req.headers(), &state.ticket) {
        return plain_response(StatusCode::UNAUTHORIZED, "입장권이 맞지 않습니다", Some(origin));
    }
    let started = Instant::now();
    let method = req.method().clone();
    let query = req.uri().query().map(str::to_string);
    let request_headers = req.headers().clone();
    let collected = match Limited::new(req.into_body(), MAX_REQUEST_BODY_BYTES).collect().await {
        Ok(collected) => collected.to_bytes(),
        Err(_) => {
            (state.log)(&format_rest_log(env, prefix, StatusCode::PAYLOAD_TOO_LARGE.as_u16(), started.elapsed().as_millis()));
            return plain_response(StatusCode::PAYLOAD_TOO_LARGE, "요청 본문이 너무 큽니다", Some(origin));
        }
    };
    let upstream_url = build_upstream_rest_url(state.targets.rest_base(env), &upstream_path, query.as_deref());
    let mut outbound = state.client.request(method, upstream_url);
    for (name, value) in &request_headers {
        if is_forwarded_request_header(name) {
            outbound = outbound.header(name, value);
        }
    }
    if !collected.is_empty() {
        outbound = outbound.body(collected);
    }
    let upstream_response = match outbound.send().await {
        Ok(response) => response,
        Err(_) => {
            (state.log)(&format_rest_log(env, prefix, StatusCode::BAD_GATEWAY.as_u16(), started.elapsed().as_millis()));
            return plain_response(StatusCode::BAD_GATEWAY, "상류 연결에 실패했습니다", Some(origin));
        }
    };
    let status = upstream_response.status();
    let upstream_headers = upstream_response.headers().clone();
    let response_body = match read_capped_response(upstream_response).await {
        Ok(body) => body,
        Err(_) => {
            (state.log)(&format_rest_log(env, prefix, StatusCode::BAD_GATEWAY.as_u16(), started.elapsed().as_millis()));
            return plain_response(StatusCode::BAD_GATEWAY, "상류 응답을 읽지 못했습니다", Some(origin));
        }
    };
    (state.log)(&format_rest_log(env, prefix, status.as_u16(), started.elapsed().as_millis()));
    let mut builder = Response::builder().status(status).header(CACHE_CONTROL, "no-store");
    for (name, value) in &upstream_headers {
        if is_forwarded_response_header(name) {
            builder = builder.header(name, value);
        }
    }
    builder = append_cors_headers(builder, origin);
    builder.body(Full::new(response_body)).unwrap_or_else(|_| plain_response(StatusCode::INTERNAL_SERVER_ERROR, "응답을 만들 수 없습니다", Some(origin)))
}

async fn read_capped_response(mut response: reqwest::Response) -> Result<Bytes, ()> {
    let mut buffer = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if buffer.len().saturating_add(chunk.len()) > MAX_RESPONSE_BODY_BYTES {
            return Err(());
        }
        buffer.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(buffer))
}

fn build_upstream_rest_url(base: &str, path: &str, query: Option<&str>) -> String {
    match query {
        Some(query) if !query.is_empty() => format!("{base}{path}?{query}"),
        _ => format!("{base}{path}"),
    }
}

async fn handle_ws_upgrade(req: Request<Incoming>, env: KisEnv, state: Arc<BridgeState>) -> Response<Full<Bytes>> {
    let origin = state.allowed_origin.as_str();
    if req.method() != Method::GET {
        return plain_response(StatusCode::METHOD_NOT_ALLOWED, "허용되지 않은 메서드입니다", Some(origin));
    }
    let Some(selected_protocol) = extract_ws_ticket_protocol(req.headers(), &state.ticket) else {
        return plain_response(StatusCode::UNAUTHORIZED, "입장권이 맞지 않습니다", Some(origin));
    };
    let is_upgrade = req
        .headers()
        .get(UPGRADE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let Some(ws_key) = req.headers().get(SEC_WEBSOCKET_KEY).and_then(|value| value.to_str().ok()).map(str::to_string) else {
        return plain_response(StatusCode::BAD_REQUEST, "WebSocket 요청이 올바르지 않습니다", Some(origin));
    };
    if !is_upgrade {
        return plain_response(StatusCode::BAD_REQUEST, "WebSocket 업그레이드가 필요합니다", Some(origin));
    }
    let started = Instant::now();
    let upstream_url = state.targets.ws_url(env).to_string();
    let upstream_connect = tokio::time::timeout(UPSTREAM_CONNECT_TIMEOUT, connect_async(upstream_url)).await;
    let Ok(Ok((upstream_ws, _))) = upstream_connect else {
        (state.log)(&format_ws_log(env, "error", started.elapsed().as_millis()));
        return plain_response(StatusCode::BAD_GATEWAY, "상류 연결에 실패했습니다", Some(origin));
    };
    let accept_key = derive_accept_key(ws_key.as_bytes());
    let log = state.log.clone();
    (log)(&format_ws_log(env, "open", started.elapsed().as_millis()));
    let upgrade = hyper::upgrade::on(req);
    tauri::async_runtime::spawn(async move {
        if let Ok(upgraded) = upgrade.await {
            let client_ws = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
            relay_websockets(client_ws, upstream_ws).await;
        }
        (log)(&format_ws_log(env, "closed", started.elapsed().as_millis()));
    });
    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(UPGRADE, "websocket")
        .header(CONNECTION, "Upgrade")
        .header(SEC_WEBSOCKET_ACCEPT, accept_key)
        .header(SEC_WEBSOCKET_PROTOCOL, selected_protocol)
        .body(Full::new(Bytes::new()))
        .unwrap_or_else(|_| plain_response(StatusCode::INTERNAL_SERVER_ERROR, "응답을 만들 수 없습니다", Some(origin)))
}

async fn relay_websockets<A, B>(client_ws: WebSocketStream<A>, upstream_ws: WebSocketStream<B>)
where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    B: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut client_tx, mut client_rx) = client_ws.split();
    let (mut upstream_tx, mut upstream_rx) = upstream_ws.split();
    let client_to_upstream = async {
        while let Some(Ok(message)) = client_rx.next().await {
            let closing = message.is_close();
            if upstream_tx.send(message).await.is_err() || closing {
                break;
            }
        }
        let _ = upstream_tx.close().await;
    };
    let upstream_to_client = async {
        while let Some(Ok(message)) = upstream_rx.next().await {
            let closing = message.is_close();
            if client_tx.send(message).await.is_err() || closing {
                break;
            }
        }
        let _ = client_tx.close().await;
    };
    futures_util::future::select(std::pin::pin!(client_to_upstream), std::pin::pin!(upstream_to_client)).await;
}

fn preflight_response(origin: &str) -> Response<Full<Bytes>> {
    let mut builder = Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(ACCESS_CONTROL_ALLOW_METHODS, ALLOWED_CORS_METHODS)
        .header(ACCESS_CONTROL_ALLOW_HEADERS, ALLOWED_CORS_HEADERS)
        .header(ACCESS_CONTROL_MAX_AGE, "600")
        .header(HeaderName::from_static(PRIVATE_NETWORK_HEADER), "true");
    builder = append_cors_headers(builder, origin);
    builder.body(Full::new(Bytes::new())).expect("고정 preflight 응답")
}

fn plain_response(status: StatusCode, message: &'static str, allowed_origin: Option<&str>) -> Response<Full<Bytes>> {
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(CACHE_CONTROL, "no-store");
    if let Some(origin) = allowed_origin {
        builder = append_cors_headers(builder, origin);
    }
    builder.body(Full::new(Bytes::from_static(message.as_bytes()))).expect("고정 텍스트 응답")
}

fn append_cors_headers(builder: http::response::Builder, origin: &str) -> http::response::Builder {
    let Ok(origin_value) = HeaderValue::from_str(origin) else {
        return builder;
    };
    builder
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, origin_value)
        .header(VARY, "Origin")
        .header(ACCESS_CONTROL_EXPOSE_HEADERS, EXPOSED_CORS_HEADERS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tokio_tungstenite::tungstenite::Message;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    struct RecordedRequest {
        method: String,
        uri: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    #[derive(Clone, Default)]
    struct RecordedRest {
        entries: Arc<Mutex<Vec<RecordedRequest>>>,
    }

    async fn spawn_fake_rest() -> (String, RecordedRest) {
        let recorded = RecordedRest::default();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let entries = recorded.entries.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let entries = entries.clone();
                tauri::async_runtime::spawn(async move {
                    let io = TokioIo::new(stream);
                    let service = service_fn(move |req: Request<Incoming>| {
                        let entries = entries.clone();
                        async move {
                            let method = req.method().as_str().to_string();
                            let uri = req.uri().to_string();
                            let headers: Vec<(String, String)> = req
                                .headers()
                                .iter()
                                .map(|(name, value)| (name.as_str().to_string(), value.to_str().unwrap_or("").to_string()))
                                .collect();
                            let body = req.into_body().collect().await.unwrap().to_bytes();
                            let body_text = String::from_utf8_lossy(&body).to_string();
                            entries.lock().unwrap().push(RecordedRequest { method, uri, headers, body: body_text });
                            Ok::<_, Infallible>(
                                Response::builder()
                                    .status(StatusCode::OK)
                                    .header(CONTENT_TYPE, "application/json")
                                    .header("tr_cont", "M")
                                    .header("tr_id", "TTTC8434R")
                                    .header("x-internal-drop", "nope")
                                    .body(Full::new(Bytes::from_static(br#"{"rt_cd":"0"}"#)))
                                    .unwrap(),
                            )
                        }
                    });
                    let _ = http1::Builder::new().serve_connection(io, service).await;
                });
            }
        });
        (format!("http://127.0.0.1:{port}"), recorded)
    }

    async fn spawn_fake_ws() -> (String, Arc<Mutex<Vec<String>>>) {
        let seen_protocols = Arc::new(Mutex::new(Vec::new()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let protocols = seen_protocols.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let protocols = protocols.clone();
                tauri::async_runtime::spawn(async move {
                    #[allow(clippy::result_large_err)]
                    let callback = |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
                                    resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                        if let Some(proto) = req.headers().get(SEC_WEBSOCKET_PROTOCOL).and_then(|v| v.to_str().ok()) {
                            protocols.lock().unwrap().push(proto.to_string());
                        }
                        Ok(resp)
                    };
                    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
                        return;
                    };
                    let _ = ws.send(Message::Text(r#"{"header":{"tr_id":"PINGPONG"}}"#.into())).await;
                    while let Some(Ok(message)) = ws.next().await {
                        if let Message::Text(text) = message {
                            let _ = ws.send(Message::Text(format!("echo:{text}").into())).await;
                        } else if message.is_close() {
                            break;
                        }
                    }
                });
            }
        });
        (format!("ws://127.0.0.1:{port}"), seen_protocols)
    }

    #[test]
    fn release_builds_lock_targets_to_the_four_kis_constants() {
        let locked = BridgeTargets::from_overrides(
            Some("http://127.0.0.1:1111"),
            Some("http://127.0.0.1:2222"),
            Some("ws://127.0.0.1:3333"),
            Some("ws://127.0.0.1:4444"),
            false,
        );
        assert_eq!(locked, BridgeTargets::production());
        let dev = BridgeTargets::from_overrides(Some("http://127.0.0.1:1111/"), None, Some("ws://127.0.0.1:3333/"), None, true);
        assert_eq!(dev.real_rest, "http://127.0.0.1:1111");
        assert_eq!(dev.mock_rest, MOCK_REST_BASE);
        assert_eq!(dev.real_ws, "ws://127.0.0.1:3333");
        assert_eq!(dev.mock_ws, MOCK_WS_URL);
    }

    #[test]
    fn route_parser_enforces_four_routes_and_rest_prefix_allowlist_without_traversal() {
        assert_eq!(
            parse_route("/kis/real/rest/oauth2/tokenP"),
            Ok(BridgeRoute::Rest { env: KisEnv::Real, prefix: RestPrefix::Oauth2, upstream_path: "/oauth2/tokenP".to_string() })
        );
        assert_eq!(
            parse_route("/kis/mock/rest/uapi/domestic-stock/v1/trading/order-cash"),
            Ok(BridgeRoute::Rest {
                env: KisEnv::Mock,
                prefix: RestPrefix::Uapi,
                upstream_path: "/uapi/domestic-stock/v1/trading/order-cash".to_string(),
            })
        );
        assert_eq!(parse_route("/kis/real/ws"), Ok(BridgeRoute::Ws { env: KisEnv::Real }));
        assert_eq!(parse_route("/kis/mock/ws"), Ok(BridgeRoute::Ws { env: KisEnv::Mock }));
        assert_eq!(parse_route("/kis/real/rest/admin/secret"), Err(StatusCode::FORBIDDEN));
        assert_eq!(parse_route("/kis/real/rest/uapi/../admin"), Err(StatusCode::FORBIDDEN));
        assert_eq!(parse_route("/kis/real/rest/uapi/%2e%2e/admin"), Err(StatusCode::FORBIDDEN));
        assert_eq!(parse_route("/kis/real/rest/uapi//double"), Err(StatusCode::FORBIDDEN));
        assert_eq!(parse_route("/kis/real/rest/uapi/@evil"), Err(StatusCode::FORBIDDEN));
        assert_eq!(parse_route("/other/path"), Err(StatusCode::NOT_FOUND));
    }

    #[test]
    fn rest_bridge_enforces_origin_ticket_prefix_header_allowlist_and_cors() {
        tauri::async_runtime::block_on(async {
            let (real_rest, recorded) = spawn_fake_rest().await;
            let (mock_rest, mock_recorded) = spawn_fake_rest().await;
            let targets = BridgeTargets { real_rest, mock_rest, real_ws: REAL_WS_URL.into(), mock_ws: MOCK_WS_URL.into() };
            let logs = Arc::new(Mutex::new(Vec::<String>::new()));
            let log_ref = logs.clone();
            let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(move |line| log_ref.lock().unwrap().push(line.to_string())))
                .await
                .unwrap();
            let client = reqwest::Client::new();
            let base = format!("http://127.0.0.1:{}", handle.port());

            let no_origin = client.get(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance")).send().await.unwrap();
            assert_eq!(no_origin.status(), StatusCode::FORBIDDEN);

            let app_origin = client
                .get(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance"))
                .header(ORIGIN, "https://tikk.trading")
                .header(TICKET_HEADER, handle.ticket())
                .send()
                .await
                .unwrap();
            assert_eq!(app_origin.status(), StatusCode::FORBIDDEN);

            let bad_ticket = client
                .get(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, "wrong-ticket")
                .send()
                .await
                .unwrap();
            assert_eq!(bad_ticket.status(), StatusCode::UNAUTHORIZED);

            let bad_prefix = client
                .get(format!("{base}/kis/real/rest/internal/nope"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, handle.ticket())
                .send()
                .await
                .unwrap();
            assert_eq!(bad_prefix.status(), StatusCode::FORBIDDEN);

            let bad_method = client
                .delete(format!("{base}/kis/real/rest/uapi/test"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, handle.ticket())
                .send()
                .await
                .unwrap();
            assert_eq!(bad_method.status(), StatusCode::METHOD_NOT_ALLOWED);

            assert!(recorded.entries.lock().unwrap().is_empty(), "거절된 요청은 상류에 닿지 않아야 합니다");

            let preflight = client
                .request(Method::OPTIONS, format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/order-cash"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .send()
                .await
                .unwrap();
            assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
            assert_eq!(preflight.headers().get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), DEFAULT_VAULT_ORIGIN);
            assert_eq!(preflight.headers().get(PRIVATE_NETWORK_HEADER).unwrap(), "true");

            let ok = client
                .post(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/order-cash?CANO=50012356"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, handle.ticket())
                .header(CONTENT_TYPE, "application/json")
                .header("appkey", "PS-CANARY-APPKEY-1")
                .header("appsecret", "CANARY-SECRET-1")
                .header("authorization", "Bearer CANARY-TOKEN-1")
                .header("tr_id", "TTTC0012U")
                .header("cookie", "should-not-forward=1")
                .header("x-evil", "strip-me")
                .body(r#"{"PDNO":"005930"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(ok.status(), StatusCode::OK);
            assert_eq!(ok.headers().get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), DEFAULT_VAULT_ORIGIN);
            assert_eq!(ok.headers().get("tr_cont").unwrap(), "M");
            assert!(ok.headers().get("x-internal-drop").is_none());
            assert_eq!(ok.text().await.unwrap(), r#"{"rt_cd":"0"}"#);

            {
                let seen = recorded.entries.lock().unwrap();
                assert_eq!(seen.len(), 1);
                assert_eq!(seen[0].method, "POST");
                assert_eq!(seen[0].uri, "/uapi/domestic-stock/v1/trading/order-cash?CANO=50012356");
                assert_eq!(seen[0].body, r#"{"PDNO":"005930"}"#);
                let header_names: Vec<&str> = seen[0].headers.iter().map(|(name, _)| name.as_str()).collect();
                assert!(header_names.contains(&"appkey"));
                assert!(header_names.contains(&"appsecret"));
                assert!(header_names.contains(&"authorization"));
                assert!(header_names.contains(&"tr_id"));
                assert!(!header_names.contains(&"cookie"));
                assert!(!header_names.contains(&"origin"));
                assert!(!header_names.contains(&TICKET_HEADER));
                assert!(!header_names.contains(&"x-evil"));
            }

            let mock_ok = client
                .post(format!("{base}/kis/mock/rest/oauth2/tokenP"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, handle.ticket())
                .header(CONTENT_TYPE, "application/json")
                .body(r#"{"grant_type":"client_credentials"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(mock_ok.status(), StatusCode::OK);
            assert_eq!(mock_recorded.entries.lock().unwrap().len(), 1);
        });
    }

    #[test]
    fn ws_bridge_enforces_origin_and_ticket_strips_protocol_upstream_and_relays_frames() {
        tauri::async_runtime::block_on(async {
            let (real_ws, seen_protocols) = spawn_fake_ws().await;
            let targets = BridgeTargets { real_rest: REAL_REST_BASE.into(), mock_rest: MOCK_REST_BASE.into(), real_ws, mock_ws: MOCK_WS_URL.into() };
            let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(|_| {})).await.unwrap();
            let ws_url = format!("ws://127.0.0.1:{}/kis/real/ws", handle.port());

            let mut wrong_origin = ws_url.clone().into_client_request().unwrap();
            wrong_origin.headers_mut().insert(ORIGIN, HeaderValue::from_static("https://tikk.trading"));
            wrong_origin
                .headers_mut()
                .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket())).unwrap());
            assert!(connect_async(wrong_origin).await.is_err());

            let mut wrong_ticket = ws_url.clone().into_client_request().unwrap();
            wrong_ticket.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
            wrong_ticket.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static("tikk-bridge.bad"));
            assert!(connect_async(wrong_ticket).await.is_err());

            let expected_proto = format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket());
            let mut valid = ws_url.into_client_request().unwrap();
            valid.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
            valid.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&expected_proto).unwrap());
            let (mut ws, response) = connect_async(valid).await.unwrap();
            assert_eq!(response.headers().get(SEC_WEBSOCKET_PROTOCOL).and_then(|v| v.to_str().ok()), Some(expected_proto.as_str()));

            let ping = ws.next().await.unwrap().unwrap();
            assert_eq!(ping, Message::Text(r#"{"header":{"tr_id":"PINGPONG"}}"#.into()));
            ws.send(Message::Text("subscribe:H0STCNI0".into())).await.unwrap();
            let echoed = ws.next().await.unwrap().unwrap();
            assert_eq!(echoed, Message::Text("echo:subscribe:H0STCNI0".into()));
            let _ = ws.close(None).await;

            assert!(seen_protocols.lock().unwrap().is_empty(), "입장권이 든 Sec-WebSocket-Protocol을 상류 한투에 넘기면 안 됩니다");
        });
    }

    #[test]
    fn bridge_logs_and_error_bodies_never_record_appkey_secret_token_ticket_or_body() {
        tauri::async_runtime::block_on(async {
            let (real_rest, _) = spawn_fake_rest().await;
            let (real_ws, _) = spawn_fake_ws().await;
            let dead = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_port = dead.local_addr().unwrap().port();
            drop(dead);
            let targets = BridgeTargets {
                real_rest,
                mock_rest: format!("http://127.0.0.1:{dead_port}"),
                real_ws,
                mock_ws: format!("ws://127.0.0.1:{dead_port}"),
            };
            let logs = Arc::new(Mutex::new(Vec::<String>::new()));
            let log_ref = logs.clone();
            let handle = start_with(DEFAULT_VAULT_ORIGIN.to_string(), targets, Arc::new(move |line| log_ref.lock().unwrap().push(line.to_string())))
                .await
                .unwrap();
            let client = reqwest::Client::new();
            let base = format!("http://127.0.0.1:{}", handle.port());

            let canaries = [
                "PS-CANARY-APPKEY-999",
                "CANARY-APPSECRET-888",
                "CANARY-BEARER-777",
                "CANARY-APPROVAL-666",
                "CANARY-ORDER-BODY-555",
                "50012356",
                handle.ticket(),
            ];

            let ok = client
                .post(format!("{base}/kis/real/rest/uapi/domestic-stock/v1/trading/order-cash?CANO=50012356"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, handle.ticket())
                .header("appkey", canaries[0])
                .header("appsecret", canaries[1])
                .header("authorization", format!("Bearer {}", canaries[2]))
                .body(format!(r#"{{"note":"{}"}}"#, canaries[4]))
                .send()
                .await
                .unwrap();
            assert_eq!(ok.status(), StatusCode::OK);

            let failed = client
                .post(format!("{base}/kis/mock/rest/oauth2/tokenP"))
                .header(ORIGIN, DEFAULT_VAULT_ORIGIN)
                .header(TICKET_HEADER, handle.ticket())
                .header("appkey", canaries[0])
                .header("appsecret", canaries[1])
                .body(format!(r#"{{"appkey":"{}","appsecret":"{}"}}"#, canaries[0], canaries[1]))
                .send()
                .await
                .unwrap();
            assert_eq!(failed.status(), StatusCode::BAD_GATEWAY);
            let error_body = failed.text().await.unwrap();

            let mut ws_req = format!("ws://127.0.0.1:{}/kis/real/ws", handle.port()).into_client_request().unwrap();
            ws_req.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
            ws_req
                .headers_mut()
                .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket())).unwrap());
            let (mut ws, _) = connect_async(ws_req).await.unwrap();
            let _ = ws.next().await;
            ws.send(Message::Text(format!(r#"{{"approval_key":"{}"}}"#, canaries[3]).into())).await.unwrap();
            let _ = ws.next().await;
            let _ = ws.close(None).await;
            tokio::time::sleep(Duration::from_millis(50)).await;

            let mut dead_ws_req = format!("ws://127.0.0.1:{}/kis/mock/ws", handle.port()).into_client_request().unwrap();
            dead_ws_req.headers_mut().insert(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
            dead_ws_req
                .headers_mut()
                .insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_str(&format!("{WS_PROTOCOL_PREFIX}{}", handle.ticket())).unwrap());
            assert!(connect_async(dead_ws_req).await.is_err());

            let recorded_logs = logs.lock().unwrap();
            assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] rest real /uapi/ status=200 ")), "{recorded_logs:?}");
            assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] rest mock /oauth2/ status=502 ")), "{recorded_logs:?}");
            assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] ws real open ")), "{recorded_logs:?}");
            assert!(recorded_logs.iter().any(|line| line.starts_with("[kis-bridge] ws mock error ")), "{recorded_logs:?}");
            for canary in canaries {
                assert!(!error_body.contains(canary), "오류 본문에 비밀값 {canary}가 포함됐습니다: {error_body}");
                for line in recorded_logs.iter() {
                    assert!(!line.contains(canary), "로그에 비밀값 {canary}가 포함됐습니다: {line}");
                }
            }
        });
    }

    #[test]
    fn path_and_header_guards_reject_encoded_traversal_controls_and_duplicate_headers() {
        for bad in [
            "/uapi/..;/secret",
            "/uapi/%252e%252e/secret",
            "/uapi/a%00b",
            "/uapi/a%0d%0ab",
            "/uapi/%2",
            "/uapi/foo;..",
        ] {
            assert!(!is_safe_path(bad), "위험 경로가 통과했습니다: {bad}");
        }
        assert!(is_safe_path("/uapi/domestic-stock/v1/trading/order-cash"));

        let mut dup_origin = HeaderMap::new();
        dup_origin.append(ORIGIN, HeaderValue::from_static(DEFAULT_VAULT_ORIGIN));
        dup_origin.append(ORIGIN, HeaderValue::from_static("https://evil.example"));
        assert!(!has_allowed_origin(&dup_origin, DEFAULT_VAULT_ORIGIN));

        let mut dup_ticket = HeaderMap::new();
        dup_ticket.append(TICKET_HEADER, HeaderValue::from_static("ticket-1"));
        dup_ticket.append(TICKET_HEADER, HeaderValue::from_static("ticket-2"));
        assert!(!has_valid_rest_ticket(&dup_ticket, "ticket-1"));
    }
}
