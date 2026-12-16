mod collect;
mod store;
mod svg;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::StockCode;

use crate::api::{ApiErrorCode, SymbolCode, SymbolLogo};
use crate::http::{ApiFailure, AppState};

pub use collect::{CALL_SPACING, COLLECT_AT, DEFAULT_LOGO_BASE_URL, DayOutcome, LogoClient, LogoSchedule, StopReason, collect_day, run_loop};
pub use store::{HIDDEN_FILE, LOGO_FOLDER, LogoFolder};
pub use svg::MAX_LOGO_BYTES;

pub const MAX_LOGO_SYMBOLS: usize = 100;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/api/symbol-logos", get(logos))
}

async fn logos(State(st): State<Arc<AppState>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Vec<SymbolLogo>>, ApiFailure> {
    shown_logos(st.collector_paths.shared_dir().map(PathBuf::from), &q).await
}

pub async fn shown_logos(shared_dir: Option<PathBuf>, q: &HashMap<String, String>) -> Result<Json<Vec<SymbolLogo>>, ApiFailure> {
    let codes = requested_codes(q)?;
    let Some(shared_dir) = shared_dir.filter(|_| !codes.is_empty()) else {
        return Ok(Json(Vec::new()));
    };
    let found = tokio::task::spawn_blocking(move || LogoFolder::in_shared(&shared_dir).read_shown(&codes))
        .await
        .map_err(|_| ApiFailure::new(ApiErrorCode::Internal, "종목 로고를 읽지 못했습니다"))?;
    Ok(Json(found.into_iter().map(|(code, svg)| SymbolLogo { symbol: SymbolCode(code.as_str().to_owned()), svg }).collect()))
}

fn requested_codes(q: &HashMap<String, String>) -> Result<Vec<StockCode>, ApiFailure> {
    let raw = q.get("symbols").map_or("", String::as_str);
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    if raw.split(',').count() > MAX_LOGO_SYMBOLS {
        return Err(ApiFailure::bad_request(format!("종목은 한 번에 {MAX_LOGO_SYMBOLS}개까지입니다")));
    }
    let mut codes = Vec::new();
    for text in raw.split(',') {
        let code = StockCode::parse(text).map_err(|error| ApiFailure::bad_request(format!("{error}: {text}")))?;
        if !codes.contains(&code) {
            codes.push(code);
        }
    }
    Ok(codes)
}
