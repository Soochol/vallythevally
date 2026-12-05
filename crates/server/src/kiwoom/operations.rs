use std::sync::Arc;

use axum::Router;
use axum::extract::State;
use axum::response::Json;
use axum::routing::{get, post};
use serde::Serialize;

use super::rest::GateReport;
use crate::http::AppState;
use crate::market_source::health::SourceHealthReport;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiwoomHealthReport {
    pub health: SourceHealthReport,
    pub gates: GateReport,
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/api/system/kiwoom/health", get(health)).route("/api/system/kiwoom/paths/reset", post(reset_paths))
}

fn report(state: &AppState) -> KiwoomHealthReport {
    KiwoomHealthReport { health: state.rest.health(), gates: state.rest.gates() }
}

async fn health(State(state): State<Arc<AppState>>) -> Json<KiwoomHealthReport> {
    Json(report(&state))
}

async fn reset_paths(State(state): State<Arc<AppState>>) -> Json<KiwoomHealthReport> {
    state.rest.clear_stopped_paths();
    tracing::warn!("운영 요청으로 키움 경로 멈춤과 경로 관문을 모두 풀었습니다");
    Json(report(&state))
}
