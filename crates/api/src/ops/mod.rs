mod collector;
mod feed_lag;
mod hub_limits;
mod network;
mod service_settings;
mod single_flight;
mod status;
mod traffic;
mod trading_secs;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::{Request, State};
use axum::handler::Handler;
use axum::http::StatusCode;
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json, Router};
use contract::audit::AuditEvent;
use contract::ops::{OpsSurface, Role};
use serde::Serialize;
use tokio::sync::Semaphore;

use crate::app::{AppState, Shared};
use crate::clock::Clock;
use crate::error::ApiError;
use crate::read_limit::{ReadClass, ReadLimits, ReadSubject};
use crate::roles::RequireRole;

pub use collector::{OPS_COLLECTOR_FILES_CACHE_MS, OPS_COLLECTOR_STATUS_CACHE_MS};
pub(crate) use feed_lag::spawn_feed_lag;
pub(crate) use hub_limits::{HubLink, spawn_hub_limits};
pub use status::OPS_STATUS_CACHE_MS;
pub(crate) use traffic::spawn_traffic;

pub const OPS_CONCURRENCY: usize = 2;
pub const OPS_VIEW_AUDIT_WINDOW_MS: i64 = 3_600_000;
const BUSY_RETRY_MS: i64 = 1000;

#[derive(Clone)]
pub struct OpsSlots {
    permits: Arc<Semaphore>,
    clock: Arc<dyn Clock>,
}

impl OpsSlots {
    pub fn new(clock: Arc<dyn Clock>) -> Self {
        Self { permits: Arc::new(Semaphore::new(OPS_CONCURRENCY)), clock }
    }
}

pub async fn within_slots(State(slots): State<OpsSlots>, request: Request, next: Next) -> Response {
    let Ok(_permit) = slots.permits.try_acquire() else {
        let now_ms = slots.clock.now_ms();
        return ApiError::retry_later(StatusCode::SERVICE_UNAVAILABLE, "rate_limited", "운영 조회가 몰렸습니다. 잠시 뒤 다시 묻습니다", now_ms, now_ms + BUSY_RETRY_MS).into_response();
    };
    next.run(request).await
}

#[derive(Default)]
struct ViewLog(Mutex<HashMap<(Vec<u8>, OpsSurface), i64>>);

impl ViewLog {
    fn claim(&self, key: (Vec<u8>, OpsSurface), now_ms: i64) -> bool {
        let mut seen = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        seen.retain(|_, at_ms| now_ms - *at_ms < OPS_VIEW_AUDIT_WINDOW_MS);
        if seen.contains_key(&key) {
            return false;
        }
        seen.insert(key, now_ms);
        true
    }

    fn release(&self, key: &(Vec<u8>, OpsSurface)) {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(key);
    }
}

struct Meter {
    app: Arc<AppState>,
    reads: ReadLimits,
    views: ViewLog,
}

async fn operators_only(viewer: RequireRole, mut request: Request, next: Next) -> Response {
    request.extensions_mut().insert(viewer);
    next.run(request).await
}

async fn metered(State((meter, surface)): State<(Arc<Meter>, OpsSurface)>, Extension(viewer): Extension<RequireRole>, request: Request, next: Next) -> Response {
    let now_ms = meter.app.clock.now_ms();
    if let Err(retry_at_ms) = meter.reads.admit(ReadSubject::Account(viewer.account), ReadClass::Ops, now_ms) {
        return ApiError::retry_later(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "운영 조회가 너무 잦습니다. 잠시 뒤 다시 묻습니다", now_ms, retry_at_ms).into_response();
    }
    let response = next.run(request).await;
    if response.status().is_success() {
        record_view(meter, surface, viewer, now_ms);
    }
    response
}

fn record_view(meter: Arc<Meter>, surface: OpsSurface, viewer: RequireRole, now_ms: i64) {
    let key = (viewer.session_digest, surface);
    if !meter.views.claim(key.clone(), now_ms) {
        return;
    }
    let pending = meter.app.store.begin_view_audit();
    tokio::spawn(async move {
        let _pending = pending;
        if let Err(error) = meter.app.store.append_audit(viewer.account, now_ms, viewer.device_key, AuditEvent::OpsViewed { surface }).await {
            tracing::warn!(%error, "운영 조회 감사를 남기지 못했습니다");
            meter.views.release(&key);
        }
    });
}

struct OpsRouter {
    meter: Arc<Meter>,
    slots: OpsSlots,
    router: Router<Arc<AppState>>,
}

impl OpsRouter {
    fn new(app: Arc<AppState>) -> Self {
        let slots = OpsSlots::new(app.clock.clone());
        Self { meter: Arc::new(Meter { app, reads: ReadLimits::default(), views: ViewLog::default() }), slots, router: Router::new() }
    }

    fn get<H, T>(mut self, surface: OpsSurface, path: &str, handler: H) -> Self
    where
        H: Handler<T, Arc<AppState>>,
        T: 'static,
    {
        let read_handler = handler
            .layer(from_fn_with_state(self.slots.clone(), within_slots))
            .layer(from_fn_with_state((self.meter.clone(), surface), metered));
        let route = axum::routing::get(read_handler)
            .fallback(|| async { ApiError::method_not_allowed().into_response() })
            .layer(from_fn_with_state(self.meter.app.clone(), operators_only));
        self.router = self.router.route(path, route);
        self
    }
}

pub(crate) fn routes(app: Arc<AppState>) -> Router<Arc<AppState>> {
    let operator = app.operator_config();
    let views = Arc::new(collector::CollectorViews::new(operator.socket_timeout));
    let board = Arc::new(status::StatusBoard::new(views.clone()));
    let settings = service_settings::routes(app.clone()).layer(Extension(board.clone()));
    let status = move |State(state): Shared| {
        let board = board.clone();
        async move { board.current(state).await.map(Json).ok_or_else(ApiError::internal) }
    };
    let routes = OpsRouter::new(app).get(OpsSurface::Status, "/v1/ops/whoami", whoami).get(OpsSurface::Status, "/v1/ops/status", status).get(OpsSurface::Status, "/v1/ops/traffic", traffic::traffic).get(OpsSurface::Status, "/v1/ops/feed-lag", feed_lag::feed_lag);
    collector::routes(routes, views).router.merge(settings)
}

#[derive(Serialize)]
struct Whoami {
    roles: Vec<Role>,
}

async fn whoami(State(state): Shared, Extension(viewer): Extension<RequireRole>) -> Json<Whoami> {
    Json(Whoami { roles: state.roles().roles_of(viewer.account) })
}
