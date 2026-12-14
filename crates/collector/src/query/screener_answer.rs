use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use domain::{KstDate, StockCode, Venue};
use rest_pool::{PoolError, RestPool};
use browser_contract::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, LinkClosure, UnixSeconds};
use broker_io::kiwoom::api::{DailyChart, StockQuotes};
use broker_io::kiwoom::market_source::KiwoomPages;
use broker_io::kiwoom::wire::{parse_krx_daily, parse_krx_quotes};
use broker_io::market_source::{Cursor, MergeScope, Priority, SourceError};

use super::screener_wire::{
    DAILY_PATH, DAY_QUOTES_PATH, DailyBar, DailyCursor, DailyPage, DayQuote, DayQuotesRequest, DayQuotesResponse, MAX_DAY_QUOTES,
};

pub(super) fn router(pool: Arc<RestPool>) -> Router {
    Router::new()
        .route(DAILY_PATH, get(daily))
        .route(DAY_QUOTES_PATH, post(day_quotes))
        .with_state(pool)
}

struct AnswerError(ApiErrorBody);

impl AnswerError {
    fn bad_request(message: impl Into<String>) -> AnswerError {
        AnswerError(ApiErrorBody {
            code: ApiErrorCode::BadRequest,
            message: message.into(),
            reason: None,
            retry_at: None,
            manual_action_required: false,
            link_closure: LinkClosure::NotClosed,
        })
    }

    fn unknown_symbol() -> AnswerError {
        AnswerError(ApiErrorBody {
            code: ApiErrorCode::UnknownSymbol,
            message: "없는 종목입니다".to_owned(),
            reason: None,
            retry_at: None,
            manual_action_required: false,
            link_closure: LinkClosure::NotClosed,
        })
    }

    fn from_pool(error: PoolError) -> AnswerError {
        match SourceError::from(error) {
            SourceError::UnknownSymbol => AnswerError::unknown_symbol(),
            SourceError::Malformed(message) => AnswerError(ApiErrorBody {
                code: ApiErrorCode::KiwoomUnavailable,
                message,
                reason: Some(ApiErrorReason::Protocol),
                retry_at: None,
                manual_action_required: false,
                link_closure: LinkClosure::NotClosed,
            }),
            SourceError::Failed(failure) => AnswerError(ApiErrorBody {
                code: failure.code,
                message: failure.message,
                reason: Some(failure.reason),
                retry_at: failure.retry_at.map(|at| UnixSeconds(at.unix())),
                manual_action_required: failure.manual_action_required,
                link_closure: failure.link_closure,
            }),
        }
    }
}

impl IntoResponse for AnswerError {
    fn into_response(self) -> Response {
        (server::http::status_of(self.0.code), Json(ApiError { error: self.0 })).into_response()
    }
}

struct DailyRequest {
    code: StockCode,
    base: KstDate,
    cursor: Option<DailyCursor>,
}

fn parse_base_date(raw: &str) -> Option<KstDate> {
    KstDate::parse_yyyymmdd(raw).or_else(|| raw.parse::<browser_contract::KstDate>().ok().map(|date| date.0))
}

fn parse_daily_request(params: &HashMap<String, String>) -> Result<DailyRequest, AnswerError> {
    let raw_code = params.get("code").map(String::as_str).filter(|value| !value.is_empty()).ok_or_else(|| AnswerError::bad_request("code가 필요합니다"))?;
    let code = StockCode::parse(raw_code).map_err(|error| AnswerError::bad_request(format!("종목코드가 올바르지 않습니다: {error}")))?;
    let raw_base = params.get("base").map(String::as_str).filter(|value| !value.is_empty()).ok_or_else(|| AnswerError::bad_request("base가 필요합니다"))?;
    let base = parse_base_date(raw_base).ok_or_else(|| AnswerError::bad_request("base는 YYYYMMDD 또는 YYYY-MM-DD 날짜여야 합니다"))?;
    let cursor = match (params.get("cont"), params.get("lane")) {
        (None, None) => None,
        (Some(cont), Some(lane)) if !cont.is_empty() && !lane.is_empty() => Some(DailyCursor { cont: cont.clone(), lane: lane.clone() }),
        _ => return Err(AnswerError::bad_request("cont와 lane은 함께 비어 있지 않은 값으로 보내야 합니다")),
    };
    Ok(DailyRequest { code, base, cursor })
}

fn pool_cursor(pool: &RestPool, cursor: Option<DailyCursor>) -> Result<Option<Cursor>, AnswerError> {
    let Some(DailyCursor { cont, lane }) = cursor else {
        return Ok(None);
    };
    let index = pool
        .report()
        .iter()
        .position(|report| report.name == lane)
        .ok_or_else(|| AnswerError::from_pool(PoolError::LaneLost))?;
    Ok(Some(Cursor::new(format!("{index}:{cont}"))))
}

fn wire_cursor(pool: &RestPool, next: Option<Cursor>) -> Option<DailyCursor> {
    let cursor = next?;
    let (raw_index, cont) = cursor.as_str().split_once(':')?;
    let index: usize = raw_index.parse().ok()?;
    let lane = pool.report().get(index)?.name.clone();
    (!cont.is_empty()).then(|| DailyCursor { cont: cont.to_owned(), lane })
}

async fn daily(State(pool): State<Arc<RestPool>>, Query(params): Query<HashMap<String, String>>) -> Result<Json<DailyPage>, AnswerError> {
    let request = parse_daily_request(&params)?;
    let cursor = pool_cursor(&pool, request.cursor)?;
    let paged = pool
        .page(&DailyChart::new(request.code, Venue::Krx, request.base), cursor, Priority::Background, MergeScope::default())
        .await
        .map_err(AnswerError::from_pool)?;
    let Some(daily) = parse_krx_daily(paged.body) else {
        return Err(AnswerError::unknown_symbol());
    };
    for row in &daily.unreadable {
        tracing::warn!(code = request.code.as_str(), dt = %row.dt, reason = %row.reason, "키움 일봉 행을 읽지 못해 그 행만 빼고 받습니다");
    }
    let bars = daily.rows.into_iter().map(DailyBar::from).collect();
    let next = wire_cursor(&pool, paged.next);
    Ok(Json(DailyPage { bars, next }))
}

fn parse_day_quotes_request(request: DayQuotesRequest) -> Result<StockQuotes, AnswerError> {
    if request.codes.is_empty() {
        return Err(AnswerError::bad_request("codes는 비어 있을 수 없습니다"));
    }
    if request.codes.len() > MAX_DAY_QUOTES {
        return Err(AnswerError::bad_request(format!("codes는 최대 {MAX_DAY_QUOTES}개까지입니다")));
    }
    let codes: Vec<StockCode> = request
        .codes
        .iter()
        .map(|raw| StockCode::parse(raw).map_err(|error| AnswerError::bad_request(format!("종목코드가 올바르지 않습니다({raw}): {error}"))))
        .collect::<Result<_, _>>()?;
    StockQuotes::new(&codes, Venue::Krx).ok_or_else(|| AnswerError::bad_request(format!("codes는 1~{MAX_DAY_QUOTES}개여야 합니다")))
}

async fn day_quotes(
    State(pool): State<Arc<RestPool>>,
    payload: Result<Json<DayQuotesRequest>, JsonRejection>,
) -> Result<Json<DayQuotesResponse>, AnswerError> {
    let Json(request) = payload.map_err(|error| AnswerError::bad_request(format!("요청 본문을 읽지 못했습니다: {error}")))?;
    let request = parse_day_quotes_request(request)?;
    let pooled = pool.call(&request, Priority::Background, MergeScope::default()).await.map_err(AnswerError::from_pool)?;
    let quotes = parse_krx_quotes(pooled.value.body).into_iter().map(DayQuote::from).collect();
    Ok(Json(DayQuotesResponse { quotes }))
}
