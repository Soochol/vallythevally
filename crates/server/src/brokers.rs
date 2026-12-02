use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode, Symbol};

use crate::api;
use crate::http::{ApiFailure, AppState};

use crate::collected_host::CollectedHost;

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/symbols/{code}/brokers/days", get(broker_days::<H>))
        .route("/api/symbols/{code}/brokers", get(broker_day::<H>))
}

fn parse_stock(code: &str) -> Result<StockCode, ApiFailure> {
    match Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
        Symbol::Stock(stock) => Ok(stock),
        Symbol::Index(_) => Err(ApiFailure::bad_request("지수에는 수집 거래원 자료가 없습니다")),
    }
}

fn symbol_code(stock: StockCode) -> api::SymbolCode {
    api::SymbolCode(Symbol::Stock(stock).as_wire())
}

async fn broker_days<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>) -> Result<Json<api::BrokerDays>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let stock = parse_stock(&code)?;
        let result = st.services()
            .collected
            .broker_days(st.collector_paths(), stock, st.clock().now())
            .await
            .map_err(|e| internal_error("수집 거래원 날짜 목록을 읽지 못했습니다", e))?;
        Ok(api::BrokerDays {
            symbol: symbol_code(stock),
            days: result.days,
            archive_days: (!result.archive_days.is_empty()).then_some(result.archive_days),
        })
    })
    .await
    .map(Json)
}

async fn broker_day<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::BrokerDay>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let stock = parse_stock(&code)?;
        let date_str = q
            .get("date")
            .map(String::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiFailure::bad_request("date 쿼리(YYYYMMDD)가 필요합니다"))?;
        let date = KstDate::parse_yyyymmdd(date_str).ok_or_else(|| ApiFailure::bad_request(format!("date는 YYYYMMDD 형식입니다: {date_str}")))?;
        let fallback_latest = match q.get("fallback").map(String::as_str) {
            None | Some("") | Some("none") => false,
            Some("latest") => true,
            Some(other) => return Err(ApiFailure::bad_request(format!("fallback은 latest만 지원합니다: {other}"))),
        };
        let after = q.get("after").map(String::as_str);
        let (resolved_date, slice) = if fallback_latest {
            st.services()
                .collected
                .broker_day_or_latest(st.collector_paths(), stock, date, date_str, after, st.clock().now())
                .await
                .map_err(|e| internal_error("수집 거래원 자료를 읽지 못했습니다", e))?
        } else {
            let slice = st.services()
                .collected
                .broker_day(st.collector_paths(), stock, date, date_str, after, st.clock().now())
                .await
                .map_err(|e| internal_error("수집 거래원 자료를 읽지 못했습니다", e))?;
            (date_str.to_owned(), slice)
        };
        Ok(api::BrokerDay {
            symbol: symbol_code(stock),
            date: resolved_date,
            source: slice.source,
            coverage: slice.coverage,
            venue_scope: slice.venue_scope,
            snapshots: slice.snapshots,
            gaps: slice.gaps,
            live: slice.live,
            cursor: slice.cursor,
            reset: slice.reset,
        })
    })
    .await
    .map(Json)
}


fn internal_error(context: &str, detail: String) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(api::ApiErrorCode::Internal, context)
}
