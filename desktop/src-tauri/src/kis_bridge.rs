mod guard;
mod response;
mod rest;
mod ws;

use crate::shell::NavigationPolicy;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bytes::Bytes;
use guard::{has_allowed_origin, parse_route};
use http::{Request, Response, StatusCode};
use http_body_util::Full;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use response::plain_response;
use rest::handle_rest;
use serde::Serialize;
use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, State, Url};
use tokio::net::{TcpListener, TcpStream};
use ws::handle_ws_upgrade;

pub const REAL_REST_BASE: &str = "https://openapi.koreainvestment.com:9443";
pub const MOCK_REST_BASE: &str = "https://openapivts.koreainvestment.com:29443";
pub const REAL_WS_URL: &str = "ws://ops.koreainvestment.com:21000";
pub const MOCK_WS_URL: &str = "ws://ops.koreainvestment.com:31000";
pub const TOSS_REST_BASE: &str = "https://openapi.tossinvest.com";
pub const TOSS_WS_URL: &str = "wss://openapi-ws.tossinvest.com/ws/v1";
pub const DEFAULT_VAULT_ORIGIN: &str = "https://vault.tikk.trading";
pub const TICKET_HEADER: &str = "x-tikk-bridge-ticket";
pub const WS_PROTOCOL_PREFIX: &str = "tikk-bridge.";
pub const WS_BEARER_PREFIX: &str = "tikk-bearer.";

const REAL_REST_OVERRIDE: &str = "TIKK_DESKTOP_KIS_REAL_REST_URL";
const MOCK_REST_OVERRIDE: &str = "TIKK_DESKTOP_KIS_MOCK_REST_URL";
const REAL_WS_OVERRIDE: &str = "TIKK_DESKTOP_KIS_REAL_WS_URL";
const MOCK_WS_OVERRIDE: &str = "TIKK_DESKTOP_KIS_MOCK_WS_URL";
const TOSS_REST_OVERRIDE: &str = "TIKK_DESKTOP_TOSS_REST_URL";
const TOSS_WS_OVERRIDE: &str = "TIKK_DESKTOP_TOSS_WS_URL";

const TICKET_BYTES: usize = 32;
const MAX_REQUEST_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_RESPONSE_BODY_BYTES: usize = 8 * 1024 * 1024;
const UPSTREAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const ACCEPT_RETRY_DELAY: Duration = Duration::from_millis(50);

type LogSink = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrokerPolicy {
    Kis,
    Toss,
}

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
pub enum BridgeTarget {
    Kis(KisEnv),
    Toss,
}

impl BridgeTarget {
    pub fn broker(self) -> BrokerPolicy {
        match self {
            Self::Kis(_) => BrokerPolicy::Kis,
            Self::Toss => BrokerPolicy::Toss,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RestPrefix {
    Oauth2,
    Uapi,
    ApiV1,
}

impl RestPrefix {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Oauth2 => "/oauth2/",
            Self::Uapi => "/uapi/",
            Self::ApiV1 => "/api/v1/",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeRoute {
    Rest { target: BridgeTarget, prefix: RestPrefix, upstream_path: String },
    Ws { target: BridgeTarget },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeTargets {
    pub real_rest: String,
    pub mock_rest: String,
    pub real_ws: String,
    pub mock_ws: String,
    pub toss_rest: String,
    pub toss_ws: String,
}

impl BridgeTargets {
    pub fn production() -> Self {
        Self {
            real_rest: REAL_REST_BASE.to_string(),
            mock_rest: MOCK_REST_BASE.to_string(),
            real_ws: REAL_WS_URL.to_string(),
            mock_ws: MOCK_WS_URL.to_string(),
            toss_rest: TOSS_REST_BASE.to_string(),
            toss_ws: TOSS_WS_URL.to_string(),
        }
    }

    pub fn resolve() -> Self {
        Self::from_overrides(
            std::env::var(REAL_REST_OVERRIDE).ok().as_deref(),
            std::env::var(MOCK_REST_OVERRIDE).ok().as_deref(),
            std::env::var(REAL_WS_OVERRIDE).ok().as_deref(),
            std::env::var(MOCK_WS_OVERRIDE).ok().as_deref(),
            std::env::var(TOSS_REST_OVERRIDE).ok().as_deref(),
            std::env::var(TOSS_WS_OVERRIDE).ok().as_deref(),
            cfg!(debug_assertions),
        )
    }

    pub fn from_overrides(
        real_rest: Option<&str>,
        mock_rest: Option<&str>,
        real_ws: Option<&str>,
        mock_ws: Option<&str>,
        toss_rest: Option<&str>,
        toss_ws: Option<&str>,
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
            toss_rest: pick_override(toss_rest, &["http", "https"]).unwrap_or(defaults.toss_rest),
            toss_ws: pick_override(toss_ws, &["ws", "wss"]).unwrap_or(defaults.toss_ws),
        }
    }

    fn rest_base(&self, target: BridgeTarget) -> &str {
        match target {
            BridgeTarget::Kis(KisEnv::Real) => &self.real_rest,
            BridgeTarget::Kis(KisEnv::Mock) => &self.mock_rest,
            BridgeTarget::Toss => &self.toss_rest,
        }
    }

    fn ws_url(&self, target: BridgeTarget) -> &str {
        match target {
            BridgeTarget::Kis(KisEnv::Real) => &self.real_ws,
            BridgeTarget::Kis(KisEnv::Mock) => &self.mock_ws,
            BridgeTarget::Toss => &self.toss_ws,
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

fn generate_ticket() -> Result<String, String> {
    let mut bytes = [0u8; TICKET_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("다리 입장권을 만들 수 없습니다: {error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn format_rest_log(target: BridgeTarget, prefix: RestPrefix, status: u16, elapsed_ms: u128) -> String {
    match target {
        BridgeTarget::Kis(env) => format!("[kis-bridge] rest {} {} status={} {}ms", env.as_str(), prefix.as_str(), status, elapsed_ms),
        BridgeTarget::Toss => format!("[toss-bridge] rest {} status={} {}ms", prefix.as_str(), status, elapsed_ms),
    }
}

pub fn format_ws_log(target: BridgeTarget, event: &str, elapsed_ms: u128) -> String {
    match target {
        BridgeTarget::Kis(env) => format!("[kis-bridge] ws {} {} {}ms", env.as_str(), event, elapsed_ms),
        BridgeTarget::Toss => format!("[toss-bridge] ws {} {}ms", event, elapsed_ms),
    }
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
    pub kis_bridge_port: Option<u16>,
    pub kis_bridge_ticket: Option<String>,
    pub toss_bridge_port: Option<u16>,
    pub toss_bridge_ticket: Option<String>,
}

pub fn shell_info_from(version: String, bridge: Option<&KisBridgeHandle>) -> ShellInfo {
    match bridge {
        Some(bridge) => ShellInfo {
            version,
            kis_bridge_port: Some(bridge.port()),
            kis_bridge_ticket: Some(bridge.ticket().to_string()),
            toss_bridge_port: Some(bridge.port()),
            toss_bridge_ticket: Some(bridge.ticket().to_string()),
        },
        None => ShellInfo {
            version,
            kis_bridge_port: None,
            kis_bridge_ticket: None,
            toss_bridge_port: None,
            toss_bridge_ticket: None,
        },
    }
}

#[tauri::command]
pub fn shell_info(app: AppHandle, bridge: State<'_, Option<KisBridgeHandle>>) -> ShellInfo {
    shell_info_from(app.package_info().version.to_string(), bridge.inner().as_ref())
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

pub fn start_optional_from_policy(policy: &NavigationPolicy) -> Option<KisBridgeHandle> {
    start_optional_with(|| start_from_policy(policy), |line| eprintln!("{line}"))
}

fn start_optional_with(
    start: impl FnOnce() -> Result<KisBridgeHandle, String>,
    log: impl FnOnce(&str),
) -> Option<KisBridgeHandle> {
    match start() {
        Ok(bridge) => Some(bridge),
        Err(error) => {
            log(&format!("[kis-bridge] 다리를 시작하지 못해 비활성 상태로 둡니다: {error}"));
            None
        }
    }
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

trait AcceptClient: Send + 'static {
    fn accept(&self) -> impl std::future::Future<Output = std::io::Result<TcpStream>> + Send;
}

impl AcceptClient for TcpListener {
    async fn accept(&self) -> std::io::Result<TcpStream> {
        let (stream, _) = TcpListener::accept(self).await?;
        Ok(stream)
    }
}

async fn serve_loop<A: AcceptClient>(listener: A, state: Arc<BridgeState>) {
    loop {
        let stream = match listener.accept().await {
            Ok(stream) => stream,
            Err(error) => {
                (state.log)(&format!("[kis-bridge] accept error: {error}"));
                tokio::time::sleep(ACCEPT_RETRY_DELAY).await;
                continue;
            }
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
        Err(status) => return Ok(plain_response(status, "허용되지 않은 경로입니다", Some((BrokerPolicy::Kis, &state.allowed_origin)))),
    };
    match route {
        BridgeRoute::Ws { target } => Ok(handle_ws_upgrade(req, target, state).await),
        BridgeRoute::Rest { target, prefix, upstream_path } => Ok(handle_rest(req, target, prefix, upstream_path, state).await),
    }
}

#[cfg(test)]
mod tests;
