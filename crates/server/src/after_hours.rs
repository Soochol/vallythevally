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

fn minute_hms(minute_of_day: u16, second: u32) -> TimeOfDay {
    let hour = u32::from(minute_of_day / 60);
    let minute = u32::from(minute_of_day % 60);
    TimeOfDay::hms(hour, minute, second).expect("유효한 시각 범위")
}

fn session_window(session: api::AfterHoursSession, hours: crate::calendar::TradingHours) -> (TimeOfDay, TimeOfDay) {
    match session {
        api::AfterHoursSession::Pre => (minute_hms(hours.open_minute - 30, 0), minute_hms(hours.open_minute - 20, 59)),
        api::AfterHoursSession::Post => (minute_hms(hours.close_minute, 0), minute_hms(hours.close_minute + 30, 59)),
    }
}

fn parse_session(raw: Option<&str>) -> Result<api::AfterHoursSession, ApiFailure> {
    match raw {
        Some("pre") => Ok(api::AfterHoursSession::Pre),
        Some("post") => Ok(api::AfterHoursSession::Post),
        _ => Err(ApiFailure::bad_request("session은 pre 또는 post입니다")),
    }
}

fn last_in_session(rows: &[CollectedAfterHours], session: api::AfterHoursSession, hours: crate::calendar::TradingHours) -> Option<&CollectedAfterHours> {
    let (from, to) = session_window(session, hours);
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
        let paths = st.collector_paths();
        let slice = st
            .services()
            .collected
            .after_hours_day(paths.clone(), stock, date, date_str, st.clock().now())
            .await
            .map_err(|e| internal_error("수집 시간외 잔량을 읽지 못했습니다", e))?;
        let hours = crate::calendar::trading_hours_async(paths, date).await;
        let totals = last_in_session(&slice.snapshots, session, hours).map(|row| api::FeedAfterHoursTotals {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::TradingHours;

    fn hms(h: u32, m: u32, s: u32) -> TimeOfDay {
        TimeOfDay::hms(h, m, s).unwrap()
    }

    fn row(h: u32, m: u32, s: u32, ask: u64, bid: u64) -> CollectedAfterHours {
        CollectedAfterHours { recv_ms: 0, hhmmss: hms(h, m, s), total_ask_qty: ask, total_bid_qty: bid }
    }

    #[test]
    fn session_windows_follow_trading_hours() {
        assert_eq!(session_window(api::AfterHoursSession::Pre, TradingHours::DEFAULT), (hms(8, 30, 0), hms(8, 40, 59)));
        assert_eq!(session_window(api::AfterHoursSession::Post, TradingHours::DEFAULT), (hms(15, 30, 0), hms(16, 0, 59)));

        let csat = TradingHours { open_minute: 600, close_minute: 990 };
        assert_eq!(session_window(api::AfterHoursSession::Pre, csat), (hms(9, 30, 0), hms(9, 40, 59)));
        assert_eq!(session_window(api::AfterHoursSession::Post, csat), (hms(16, 30, 0), hms(17, 0, 59)));

        let new_year = TradingHours { open_minute: 600, close_minute: 930 };
        assert_eq!(session_window(api::AfterHoursSession::Pre, new_year), (hms(9, 30, 0), hms(9, 40, 59)));
        assert_eq!(session_window(api::AfterHoursSession::Post, new_year), (hms(15, 30, 0), hms(16, 0, 59)));
    }

    #[test]
    fn last_in_session_picks_rows_within_delayed_windows() {
        let rows = [
            row(8, 35, 0, 10, 1),
            row(9, 35, 0, 20, 2),
            row(9, 40, 59, 25, 3),
            row(9, 41, 0, 99, 9),
            row(15, 45, 0, 30, 4),
            row(16, 35, 0, 40, 5),
            row(17, 0, 59, 45, 6),
            row(17, 1, 0, 88, 8),
        ];

        let csat = TradingHours { open_minute: 600, close_minute: 990 };
        assert_eq!(last_in_session(&rows, api::AfterHoursSession::Pre, csat).map(|r| r.total_ask_qty), Some(25));
        assert_eq!(last_in_session(&rows, api::AfterHoursSession::Post, csat).map(|r| r.total_ask_qty), Some(45));

        let new_year = TradingHours { open_minute: 600, close_minute: 930 };
        assert_eq!(last_in_session(&rows, api::AfterHoursSession::Pre, new_year).map(|r| r.total_ask_qty), Some(25));
        assert_eq!(last_in_session(&rows, api::AfterHoursSession::Post, new_year).map(|r| r.total_ask_qty), Some(30));
    }
}
