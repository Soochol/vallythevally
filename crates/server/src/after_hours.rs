use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay};

use crate::api;
use crate::collected::kind::CollectedAfterHours;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/after-hours", get(after_hours_close::<H>))
}

fn session_window(session: api::AfterHoursSession) -> (TimeOfDay, TimeOfDay) {
    let bound = |h, m, s| TimeOfDay::hms(h, m, s).expect("고정 시각");
    match session {
        api::AfterHoursSession::Pre => (bound(8, 30, 0), bound(8, 40, 59)),
        api::AfterHoursSession::Post => (bound(15, 30, 0), bound(16, 0, 59)),
    }
}

fn parse_session(raw: Option<&str>) -> Result<api::AfterHoursSession, ApiFailure> {
    match raw {
        Some("pre") => Ok(api::AfterHoursSession::Pre),
        Some("post") => Ok(api::AfterHoursSession::Post),
        _ => Err(ApiFailure::bad_request("session은 pre 또는 post입니다")),
    }
}

fn last_in_session(rows: &[CollectedAfterHours], session: api::AfterHoursSession) -> Option<&CollectedAfterHours> {
    let (from, to) = session_window(session);
    rows.iter().rev().find(|row| row.hhmmss >= from && row.hhmmss <= to)
}

async fn after_hours_close<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Path(code): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<api::AfterHoursClose>, H::Failure> {
    st.answer(async {
        let stock = match Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
            Symbol::Stock(stock) => stock,
            Symbol::Index(_) => return Err(ApiFailure::bad_request("지수에는 시간외 잔량이 없습니다")),
        };
        let date_str = q.get("date").map(String::as_str).filter(|s| !s.is_empty()).ok_or_else(|| ApiFailure::bad_request("date 쿼리(YYYYMMDD)가 필요합니다"))?;
        let date = KstDate::parse_yyyymmdd(date_str).ok_or_else(|| ApiFailure::bad_request(format!("date는 YYYYMMDD 형식입니다: {date_str}")))?;
        let session = parse_session(q.get("session").map(String::as_str))?;
        let slice = st
            .services()
            .collected
            .after_hours_day(st.collector_paths(), stock, date, date_str, st.clock().now())
            .await
            .map_err(|e| internal_error("수집 시간외 잔량을 읽지 못했습니다", e))?;
        let totals = last_in_session(&slice.snapshots, session).map(|row| api::FeedAfterHoursTotals {
            t: api::UnixSeconds(KstTime::from_kst_civil(date, row.hhmmss).unix()),
            ask_qty: row.total_ask_qty,
            bid_qty: row.total_bid_qty,
        });
        Ok(api::AfterHoursClose { symbol: symbol_code(stock), date: date_str.to_owned(), session, totals })
    })
    .await
    .map(Json)
}

fn symbol_code(stock: StockCode) -> api::SymbolCode {
    api::SymbolCode(Symbol::Stock(stock).as_wire())
}

fn internal_error(context: &str, detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(api::ApiErrorCode::Internal, context)
}
