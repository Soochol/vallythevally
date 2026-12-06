use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use contract::envelope::GatewayKeyCertificate;
use contract::broker_profile::BROKER_PROFILES;
use contract::gateway::{BrokerRefusal, ConnectRejected, EgressAssignment, GatewayCall, GatewayBrokers, GatewayEgress, GatewayErrorCode, GatewayRequest, GatewayResponse, GatewayServerMessage, KeysAccepted};
use contract::ticket::{TicketId, TicketPublicKey};
use serde::Deserialize;

use crate::broker::{AccountPort, BrokerPort};
use crate::cell::{Cell, ConnectError, connect};
use crate::envelope::{EnvelopeRejection, GatewayKey, OnceSet, ReplayGuard, open_keys, seal_tokens};
use crate::lease::LeaseTable;
use crate::tenant::TenantCtx;
use crate::accumulate::LeaseRunner;
use crate::audit::{AuditSink, NoAudit};
use crate::watch::{AccountSocket, NoAccountSocket};

pub const MAX_ENVELOPE_BODY_BYTES: usize = 32 * 1024;
pub const MAX_REQUEST_TEXT_BYTES: usize = 16 * 1024;
pub const NOT_CONNECTED_CLOSE: u16 = 4404;
pub const BAD_REQUEST_CLOSE: u16 = 1008;
pub const TICK_INTERVAL: Duration = Duration::from_secs(1);
pub const REQUEST_QUEUE: usize = 16;

pub trait Now: Send + Sync + 'static {
    fn now_ms(&self) -> i64;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SystemNow;

impl Now for SystemNow {
    fn now_ms(&self) -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
    }
}

#[derive(Debug, Clone)]
pub struct GatewayConfig {
    pub app_origin: String,
    pub vault_origin: String,
    pub ticket_key: TicketPublicKey,
    pub certificate: GatewayKeyCertificate,
    pub egress_ips: Vec<IpAddr>,
}

pub struct Gateway<L: LeaseTable, B: BrokerPort, N: Now> {
    pub cell: Arc<Mutex<Cell<L>>>,
    broker: B,
    key: GatewayKey,
    replay: ReplayGuard,
    tickets: OnceSet<TicketId>,
    socket: Arc<dyn AccountSocket>,
    audit: Arc<dyn AuditSink>,
    config: GatewayConfig,
    now: N,
    lease_runner: Option<LeaseRunner>,
}

impl<L: LeaseTable, B: BrokerPort, N: Now> Gateway<L, B, N> {
    pub fn new(cell: Cell<L>, broker: B, key: GatewayKey, config: GatewayConfig, now: N) -> Gateway<L, B, N> {
        Gateway { cell: Arc::new(Mutex::new(cell)), broker, key, replay: ReplayGuard::default(), tickets: OnceSet::default(), socket: Arc::new(NoAccountSocket), audit: Arc::new(NoAudit), config, now, lease_runner: None }
    }

    pub fn with_account_socket(mut self, socket: Arc<dyn AccountSocket>) -> Gateway<L, B, N> {
        self.socket = socket;
        self
    }

    pub fn with_lease_runner(mut self, runner: LeaseRunner) -> Gateway<L, B, N> {
        self.lease_runner = Some(runner);
        self
    }

    pub fn with_audit(mut self, audit: Arc<dyn AuditSink>) -> Gateway<L, B, N> {
        self.audit = audit;
        self
    }

    fn now_secs(&self) -> i64 {
        self.now.now_ms().div_euclid(1000)
    }

    fn tenant(&self, ticket: &str) -> Option<TenantCtx> {
        let cell = self.cell.lock().expect("셀 잠금").config().id;
        let now = self.now_secs();
        let ctx = TenantCtx::from_ticket(&self.config.ticket_key, ticket, cell, now).ok()?;
        self.tickets.admit(ctx.ticket_id(), ctx.ticket_expires_at(), now).then_some(ctx)
    }

    pub fn tick(&self) -> usize {
        self.cell.lock().expect("셀 잠금").tick(self.now.now_ms()).len()
    }
}

impl<L: LeaseTable, B: BrokerPort + AccountPort, N: Now> Gateway<L, B, N> {
    pub async fn run_accumulate(&self, request: &contract::accumulate::AccumulateRunRequest) -> Option<contract::accumulate::AccumulateRunReply> {
        let runner = self.lease_runner.as_ref()?;
        let now = || self.now.now_ms();
        Some(crate::accumulate::run(&self.cell, &self.broker, self.audit.as_ref(), runner, request, &now).await)
    }
}

pub fn spawn_reconciler<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(gateway: Arc<Gateway<L, B, N>>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(crate::reconcile::RECONCILE_TICK_MS));
        loop {
            interval.tick().await;
            let now = || gateway.now.now_ms();
            let settled = crate::reconcile::sweep(&gateway.cell, &gateway.broker, gateway.audit.as_ref(), &now).await;
            if settled > 0 {
                tracing::info!(settled, "불확정 주문을 조회로 확정했다");
            }
        }
    })
}

pub fn spawn_ticker<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(gateway: Arc<Gateway<L, B, N>>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(TICK_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let ended = gateway.tick();
            if ended > 0 {
                tracing::info!(ended, "유예가 끝난 테넌트 Actor를 지웠다");
            }
            let now = || gateway.now.now_ms();
            crate::cell::keep_beats(&gateway.cell, &now).await;
        }
    })
}

fn origin_is(headers: &HeaderMap, expected: &str) -> bool {
    headers.get(header::ORIGIN).and_then(|value| value.to_str().ok()) == Some(expected)
}

fn rejected(status: StatusCode, code: GatewayErrorCode, refusal: Option<BrokerRefusal>) -> (StatusCode, axum::Json<ConnectRejected>) {
    (status, axum::Json(ConnectRejected { code, refusal }))
}

fn with_cors(mut response: Response, origin: &str) -> Response {
    if let Ok(origin) = HeaderValue::from_str(origin) {
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}

async fn certificate<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>) -> Response {
    with_cors(axum::Json(gateway.config.certificate).into_response(), &gateway.config.vault_origin)
}

async fn egress<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>) -> Response {
    let response = if gateway.config.egress_ips.is_empty() {
        StatusCode::NOT_FOUND.into_response()
    } else {
        axum::Json(GatewayEgress {
            ips: gateway.config.egress_ips.iter().map(ToString::to_string).collect(),
            assignment: EgressAssignment::RegisterAll,
        })
        .into_response()
    };
    with_cors(response, &gateway.config.app_origin)
}

async fn brokers<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>, headers: HeaderMap) -> Response {
    let listed = axum::Json(GatewayBrokers { brokers: BROKER_PROFILES.iter().map(|profile| profile.broker).collect() }).into_response();
    let origin = if origin_is(&headers, &gateway.config.app_origin) { &gateway.config.app_origin } else { &gateway.config.vault_origin };
    with_cors(listed, origin)
}

async fn health<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>) -> Response {
    let (config, actors) = {
        let cell = gateway.cell.lock().expect("셀 잠금");
        (cell.config(), cell.len())
    };
    axum::Json(serde_json::json!({ "cell": config.id.0, "actors": actors, "capacity": config.capacity, "lease": gateway.lease_runner.is_some() })).into_response()
}

async fn lease_certificate<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>) -> Response {
    match gateway.lease_runner.as_ref() {
        Some(runner) => with_cors(axum::Json(runner.certificate).into_response(), &gateway.config.vault_origin),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn preflight<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>, headers: HeaderMap) -> Response {
    if !origin_is(&headers, &gateway.config.vault_origin) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    let out = response.headers_mut();
    out.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("POST"));
    out.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("authorization, content-type"));
    out.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
    with_cors(response, &gateway.config.vault_origin)
}

fn connect_status(error: ConnectError) -> (StatusCode, GatewayErrorCode, Option<BrokerRefusal>) {
    match error {
        ConnectError::KeyInUse => (StatusCode::CONFLICT, GatewayErrorCode::KeyInUse, None),
        ConnectError::Busy => (StatusCode::TOO_MANY_REQUESTS, GatewayErrorCode::RateLimited, None),
        ConnectError::Revoked => (StatusCode::CONFLICT, GatewayErrorCode::NotConnected, None),
        ConnectError::CellFull => (StatusCode::SERVICE_UNAVAILABLE, GatewayErrorCode::CellFull, None),
        ConnectError::InvalidKeys => (StatusCode::BAD_REQUEST, GatewayErrorCode::InvalidKeys, None),
        ConnectError::WrongCell => (StatusCode::FORBIDDEN, GatewayErrorCode::Unknown, None),
        ConnectError::Broker { code, refusal } => (StatusCode::BAD_GATEWAY, code, refusal),
    }
}

async fn accept_keys<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>, headers: HeaderMap, body: Bytes) -> Response {
    let vault_origin = gateway.config.vault_origin.clone();
    let response = accept_keys_inner(&gateway, &headers, &body).await;
    with_cors(response, &vault_origin)
}

async fn accept_keys_inner<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(gateway: &Gateway<L, B, N>, headers: &HeaderMap, body: &[u8]) -> Response {
    if !origin_is(headers, &gateway.config.vault_origin) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let octets = headers.get(header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).is_some_and(|value| value.eq_ignore_ascii_case("application/octet-stream"));
    if !octets {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    let ticket = headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer "));
    let Some(ctx) = ticket.and_then(|ticket| gateway.tenant(ticket)) else {
        return rejected(StatusCode::UNAUTHORIZED, GatewayErrorCode::BadSignature, None).into_response();
    };
    let now_secs = gateway.now_secs();
    let opened = open_keys(&gateway.key, &gateway.replay, body, &ctx, now_secs);
    let bundle = match opened {
        Ok(bundle) => bundle,
        Err(rejection) => {
            tracing::warn!(?rejection, "키 봉투를 받지 않았다");
            let code = if rejection == EnvelopeRejection::InvalidKeys { GatewayErrorCode::InvalidKeys } else { GatewayErrorCode::EnvelopeRejected };
            return rejected(StatusCode::BAD_REQUEST, code, None).into_response();
        }
    };
    let return_key = bundle.token_return_key;
    match connect(&gateway.cell, &gateway.broker, &ctx, bundle, gateway.now.now_ms()).await {
        Ok(connected) => {
            let sealed_tokens = (!connected.token_return.tokens.is_empty()).then(|| seal_tokens(&connected.token_return, &return_key, &ctx, now_secs).and_then(|sealed| sealed.to_base64url().ok())).flatten();
            if sealed_tokens.is_none() && !connected.token_return.tokens.is_empty() {
                tracing::warn!("새 토큰을 금고로 봉하지 못했다");
            }
            (StatusCode::OK, axum::Json(KeysAccepted { reply: connected.reply, sealed_tokens })).into_response()
        }
        Err(error) => {
            let (status, code, refusal) = connect_status(error);
            tracing::info!(?code, ?refusal, "키 연결을 거절했다");
            rejected(status, code, refusal).into_response()
        }
    }
}

async fn revoke<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(runner) = gateway.lease_runner.as_ref() else { return StatusCode::NOT_FOUND.into_response() };
    if !service_env::bearer_matches(headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()), runner.internal_token.expose()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(request) = serde_json::from_slice::<contract::accumulate::GatewayRevoke>(&body) else { return StatusCode::BAD_REQUEST.into_response() };
    if gateway.cell.lock().expect("셀 잠금").revoke(request.account) {
        tracing::info!("api 요청으로 테넌트 Actor를 끝냈다");
    }
    crate::cell::flush_releases(&gateway.cell).await;
    StatusCode::NO_CONTENT.into_response()
}

async fn accumulate_run<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(runner) = gateway.lease_runner.as_ref() else { return StatusCode::NOT_FOUND.into_response() };
    if !service_env::bearer_matches(headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()), runner.internal_token.expose()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(request) = serde_json::from_slice::<contract::accumulate::AccumulateRunRequest>(&body) else { return StatusCode::BAD_REQUEST.into_response() };
    match gateway.run_accumulate(&request).await {
        Some(reply) => (StatusCode::OK, axum::Json(reply)).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
struct TicketQuery {
    ticket: String,
}

async fn account_socket<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(State(gateway): State<Arc<Gateway<L, B, N>>>, headers: HeaderMap, query: Result<Query<TicketQuery>, axum::extract::rejection::QueryRejection>, upgrade: WebSocketUpgrade) -> Response {
    if !origin_is(&headers, &gateway.config.app_origin) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(ctx) = query.ok().and_then(|Query(query)| gateway.tenant(&query.ticket)) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    upgrade.max_message_size(MAX_REQUEST_TEXT_BYTES).on_upgrade(move |socket| serve_account(gateway, ctx, socket))
}

fn text<T: serde::Serialize>(value: &T) -> Message {
    Message::Text(serde_json::to_string(value).expect("게이트웨이 메시지는 늘 JSON이 된다").into())
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = socket.send(Message::Close(Some(CloseFrame { code, reason: reason.into() }))).await;
}

async fn serve_account<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(gateway: Arc<Gateway<L, B, N>>, ctx: TenantCtx, mut socket: WebSocket) {
    let attached = gateway.cell.lock().expect("셀 잠금").attach(&ctx);
    let Some(reply) = attached else {
        let _ = socket.send(text(&ConnectRejected { code: GatewayErrorCode::NotConnected, refusal: None })).await;
        close(&mut socket, NOT_CONNECTED_CLOSE, "not_connected").await;
        return;
    };
    if socket.send(text(&reply)).await.is_err() {
        gateway.cell.lock().expect("셀 잠금").detach(&ctx, gateway.now.now_ms());
        return;
    }
    let Some(mut events) = gateway.cell.lock().expect("셀 잠금").subscribe(&ctx) else {
        close(&mut socket, NOT_CONNECTED_CLOSE, "not_connected").await;
        return;
    };
    let (requests, mut pending) = tokio::sync::mpsc::channel::<GatewayRequest>(REQUEST_QUEUE);
    let (answered, mut responses) = tokio::sync::mpsc::channel::<(GatewayResponse, bool)>(REQUEST_QUEUE);
    let worker = {
        let gateway = gateway.clone();
        tokio::spawn(async move {
            while let Some(request) = pending.recv().await {
                let detaching = matches!(request.call, GatewayCall::Detach);
                let now = || gateway.now.now_ms();
                let response = crate::desk::handle(&gateway.cell, &gateway.broker, &gateway.socket, gateway.audit.as_ref(), &ctx, request, &now).await;
                if detaching {
                    crate::cell::flush_releases(&gateway.cell).await;
                }
                if answered.send((response, detaching)).await.is_err() {
                    break;
                }
            }
        })
    };
    loop {
        tokio::select! {
            message = socket.recv() => {
                let Some(Ok(message)) = message else { break };
                match message {
                    Message::Text(body) => {
                        let Ok(request) = serde_json::from_str::<GatewayRequest>(&body) else {
                            close(&mut socket, BAD_REQUEST_CLOSE, "bad_request").await;
                            break;
                        };
                        if requests.send(request).await.is_err() {
                            break;
                        }
                    }
                    Message::Binary(_) => {
                        close(&mut socket, BAD_REQUEST_CLOSE, "bad_request").await;
                        break;
                    }
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => {}
                }
            }
            response = responses.recv() => {
                let Some((response, detaching)) = response else { break };
                if socket.send(text(&GatewayServerMessage::Response(response))).await.is_err() || detaching {
                    break;
                }
            }
            event = events.recv() => match event {
                Ok(event) => {
                    if socket.send(text(&GatewayServerMessage::Event(event))).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => tracing::warn!(skipped, "계좌 이벤트가 밀려 일부를 버렸다"),
                Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                    let _ = socket.send(text(&ConnectRejected { code: GatewayErrorCode::NotConnected, refusal: None })).await;
                    close(&mut socket, NOT_CONNECTED_CLOSE, "not_connected").await;
                    break;
                }
            },
        }
    }
    worker.abort();
    gateway.cell.lock().expect("셀 잠금").detach(&ctx, gateway.now.now_ms());
}

pub fn router<L: LeaseTable + 'static, B: BrokerPort + AccountPort + 'static, N: Now>(gateway: Arc<Gateway<L, B, N>>) -> Router {
    Router::new()
        .route("/v1/gateway-key", get(certificate::<L, B, N>))
        .route("/v1/gateway-egress", get(egress::<L, B, N>))
        .route("/v1/brokers", get(brokers::<L, B, N>))
        .route("/v1/keys", post(accept_keys::<L, B, N>).options(preflight::<L, B, N>))
        .route("/v1/gateway", get(account_socket::<L, B, N>))
        .route("/internal/v1/accumulate/run", post(accumulate_run::<L, B, N>))
        .route("/v1/gateway-lease-key", get(lease_certificate::<L, B, N>))
        .route("/internal/v1/revoke", post(revoke::<L, B, N>))
        .route("/internal/v1/health", get(health::<L, B, N>))
        .layer(DefaultBodyLimit::max(MAX_ENVELOPE_BODY_BYTES))
        .with_state(gateway)
}
