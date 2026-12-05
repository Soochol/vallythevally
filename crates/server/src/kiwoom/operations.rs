use std::sync::Arc;

use axum::Router;
use axum::extract::State;
use axum::response::Json;
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};

use super::rest::GateReport;
use crate::api::UnixSeconds;
use crate::http::{ApiFailure, AppState};
use crate::market_source::health::SourceHealthReport;
use crate::saved_bars::SavedOnly;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiwoomHealthReport {
    pub health: SourceHealthReport,
    pub gates: GateReport,
    pub saved_only_until: Option<UnixSeconds>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedOnlyRequest {
    pub until: UnixSeconds,
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/system/kiwoom/health", get(health))
        .route("/api/system/kiwoom/paths/reset", post(reset_paths))
        .route("/api/system/kiwoom/saved-only", post(force_saved).delete(end_saved))
}

fn report(state: &AppState) -> KiwoomHealthReport {
    let now = state.clock.now();
    let saved_only_until = state.saved_only.until().filter(|until| now < *until).map(|until| UnixSeconds(until.unix()));
    KiwoomHealthReport { health: state.rest.health(), gates: state.rest.gates(), saved_only_until }
}

async fn health(State(state): State<Arc<AppState>>) -> Json<KiwoomHealthReport> {
    Json(report(&state))
}

async fn reset_paths(State(state): State<Arc<AppState>>) -> Json<KiwoomHealthReport> {
    state.rest.clear_stopped_paths();
    tracing::warn!("운영 요청으로 키움 경로 멈춤과 경로 관문을 모두 풀었습니다");
    Json(report(&state))
}

async fn force_saved(State(state): State<Arc<AppState>>, Json(request): Json<SavedOnlyRequest>) -> Result<Json<KiwoomHealthReport>, ApiFailure> {
    let now = state.clock.now();
    let seconds = request.until.0 - now.unix();
    if seconds <= 0 || seconds > SavedOnly::LONGEST_SECS {
        return Err(ApiFailure::bad_request(format!("until은 지금부터 {}시간 안의 미래 시각이어야 합니다", SavedOnly::LONGEST_SECS / 3600)));
    }
    let until = domain::KstTime::from_unix(request.until.0);
    state.saved_only.set(Some(until));
    tracing::warn!(%until, "운영 요청으로 그 시각까지 차트 봉을 저장 자료로만 답합니다");
    Ok(Json(report(&state)))
}

async fn end_saved(State(state): State<Arc<AppState>>) -> Json<KiwoomHealthReport> {
    state.saved_only.set(None);
    tracing::warn!("운영 요청으로 저장 자료 강제를 끝냈습니다");
    Json(report(&state))
}
