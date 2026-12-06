use std::sync::Arc;

use axum::Router;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::{HeaderName, HeaderValue};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::post;
use domain::{IndexCode, KstDate, Period, StockCode};
use rest_pool::{CoolingCause, PoolError, RestPool};
use server::api::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, LinkClosure, UnixSeconds};
use server::kiwoom::api::{
    AfterCloseInvestorTrade, DailyChart, DailyStockPrice, IndexDailyChart, IndexMinuteChart, MinuteChart, StockForeignHoldings, StockInvestorChart, StockProgramStatus,
};
use server::kiwoom::error::CodeKey;
use server::kiwoom::market_source::KiwoomPages;
use server::kiwoom::wire::{DroppedChartRow, DroppedHistoryRow, parse_history_daily_bars, parse_history_minute_bars};
use server::market_source::{Cursor, MergeScope, Priority, SourceError};

use crate::history::wire::{
    ERROR_KIND_DAILY_LIMIT, ERROR_KIND_HEADER, ERROR_KIND_LANE_LOST, FETCH_PATH, HistoryCursor, HistoryFetchRequest, HistoryFetchResponse, HistoryPayload, HistoryRequestKind,
    WireCreditDay, WireDailyBar, WireDroppedRow, WireForeignHoldingDay, WireInvestorDay, WireMinuteBar, WireStockInvestorDay, WireStockProgramDay,
};

pub fn router(pool: Arc<RestPool>) -> Router {
    Router::new().route(FETCH_PATH, post(fetch)).with_state(pool)
}

struct AnswerError {
    body: ApiErrorBody,
    kind: Option<&'static str>,
}

impl AnswerError {
    fn bad_request(message: impl Into<String>) -> AnswerError {
        AnswerError {
            body: ApiErrorBody {
                code: ApiErrorCode::BadRequest,
                message: message.into(),
                reason: None,
                retry_at: None,
                manual_action_required: false,
                link_closure: LinkClosure::NotClosed,
            },
            kind: None,
        }
    }

    fn unknown_symbol() -> AnswerError {
        AnswerError {
            body: ApiErrorBody {
                code: ApiErrorCode::UnknownSymbol,
                message: "없는 종목입니다".to_owned(),
                reason: None,
                retry_at: None,
                manual_action_required: false,
                link_closure: LinkClosure::NotClosed,
            },
            kind: None,
        }
    }

    fn from_pool_with_report(pool: &RestPool, error: PoolError) -> AnswerError {
        let all_rate_limited = matches!(error, PoolError::Cooling { .. }) && {
            let report = pool.report();
            !report.is_empty() && report.iter().all(|lane| lane.cooling_cause == Some(CoolingCause::RateLimited))
        };
        let mut answer = Self::from_pool(error);
        if all_rate_limited {
            answer.body.reason = Some(ApiErrorReason::RateLimited);
        }
        answer
    }

    fn from_pool(error: PoolError) -> AnswerError {
        let kind = match &error {
            PoolError::LaneLost => Some(ERROR_KIND_LANE_LOST),
            PoolError::Kiwoom(kiwoom)
                if matches!(kiwoom.failure().and_then(|failure| failure.detail()), Some(CodeKey::Rest(1701 | 1702))) =>
            {
                Some(ERROR_KIND_DAILY_LIMIT)
            }
            _ => None,
        };
        let body = match SourceError::from(error) {
            SourceError::UnknownSymbol => return AnswerError::unknown_symbol(),
            SourceError::Malformed(message) => ApiErrorBody {
                code: ApiErrorCode::KiwoomUnavailable,
                message,
                reason: Some(ApiErrorReason::Protocol),
                retry_at: None,
                manual_action_required: false,
                link_closure: LinkClosure::NotClosed,
            },
            SourceError::Failed(failure) => ApiErrorBody {
                code: failure.code,
                message: failure.message,
                reason: Some(failure.reason),
                retry_at: failure.retry_at.map(|at| UnixSeconds(at.unix())),
                manual_action_required: failure.manual_action_required,
                link_closure: failure.link_closure,
            },
        };
        AnswerError { body, kind }
    }
}

impl IntoResponse for AnswerError {
    fn into_response(self) -> Response {
        let mut response = (server::http::status_of(self.body.code), Json(ApiError { error: self.body })).into_response();
        if let Some(kind) = self.kind {
            response
                .headers_mut()
                .insert(HeaderName::from_static(ERROR_KIND_HEADER), HeaderValue::from_static(kind));
        }
        response
    }
}

fn parse_date(raw: &str, field: &str) -> Result<KstDate, AnswerError> {
    KstDate::parse_yyyymmdd(raw)
        .or_else(|| raw.parse::<server::api::KstDate>().ok().map(|date| date.0))
        .ok_or_else(|| AnswerError::bad_request(format!("{field}는 YYYYMMDD 또는 YYYY-MM-DD 날짜여야 합니다")))
}

fn parse_stock_code(raw: &str) -> Result<StockCode, AnswerError> {
    StockCode::parse(raw).map_err(|error| AnswerError::bad_request(format!("종목코드가 올바르지 않습니다: {error}")))
}

fn parse_index_code(raw: &str) -> Result<IndexCode, AnswerError> {
    IndexCode::parse(raw).map_err(|error| AnswerError::bad_request(format!("지수코드가 올바르지 않습니다: {error}")))
}

fn pool_cursor(pool: &RestPool, cursor: Option<HistoryCursor>) -> Result<Option<Cursor>, AnswerError> {
    let Some(HistoryCursor { cont, lane }) = cursor else {
        return Ok(None);
    };
    if cont.is_empty() || lane.is_empty() {
        return Err(AnswerError::bad_request("cont와 lane은 비어 있을 수 없습니다"));
    }
    let index = pool
        .report()
        .iter()
        .position(|report| report.name == lane)
        .ok_or_else(|| AnswerError::from_pool(PoolError::LaneLost))?;
    Ok(Some(Cursor::new(format!("{index}:{cont}"))))
}

fn wire_cursor(pool: &RestPool, next: Option<Cursor>) -> Option<HistoryCursor> {
    let cursor = next?;
    let (raw_index, cont) = cursor.as_str().split_once(':')?;
    let index: usize = raw_index.parse().ok()?;
    let lane = pool.report().get(index)?.name.clone();
    (!cont.is_empty()).then(|| HistoryCursor { cont: cont.to_owned(), lane })
}

fn chart_dropped(target: &str, dropped: Vec<DroppedChartRow>) -> Vec<WireDroppedRow> {
    dropped
        .into_iter()
        .map(|row| {
            let reason = row.reason.to_string();
            tracing::warn!(target, key = %row.raw_time, %reason, "히스토리 차트 행을 읽지 못해 건너뜁니다");
            WireDroppedRow { key: row.raw_time, reason }
        })
        .collect()
}

fn history_dropped(target: &str, dropped: Vec<DroppedHistoryRow>) -> Vec<WireDroppedRow> {
    dropped
        .into_iter()
        .map(|row| {
            let reason = row.reason.to_string();
            tracing::warn!(target, key = %row.raw_key, %reason, "히스토리 응답 행을 읽지 못해 건너뜁니다");
            WireDroppedRow { key: row.raw_key, reason }
        })
        .collect()
}

async fn fetch(
    State(pool): State<Arc<RestPool>>,
    payload: Result<Json<HistoryFetchRequest>, JsonRejection>,
) -> Result<Json<HistoryFetchResponse>, AnswerError> {
    let Json(request) = payload.map_err(|error| AnswerError::bad_request(format!("요청 본문을 읽지 못했습니다: {error}")))?;
    let cursor = pool_cursor(&pool, request.cursor)?;
    let response = match request.kind {
        HistoryRequestKind::Daily { code, venue, base } => {
            let stock = parse_stock_code(&code)?;
            let base = parse_date(&base, "base")?;
            let req = DailyChart::new(stock, venue.into(), base);
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = parse_history_daily_bars(paged.body);
            let dropped = chart_dropped(stock.as_str(), parsed.dropped);
            let rows: Vec<WireDailyBar> = parsed.rows.iter().map(WireDailyBar::from).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::Daily { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::Minute { code, venue, base } => {
            let stock = parse_stock_code(&code)?;
            let base = parse_date(&base, "base")?;
            let req = MinuteChart::new(stock, venue.into(), Period::M1, base).expect("M1은 분봉 주기다");
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = parse_history_minute_bars(paged.body);
            let dropped = chart_dropped(stock.as_str(), parsed.dropped);
            let rows: Vec<WireMinuteBar> = parsed.rows.iter().map(|(day, bar)| WireMinuteBar::from((*day, bar))).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::Minute { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::IndexDaily { code, base } => {
            let index = parse_index_code(&code)?;
            let base = parse_date(&base, "base")?;
            let req = IndexDailyChart::new(index, base);
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = parse_history_daily_bars(paged.body);
            let dropped = chart_dropped(index.as_str(), parsed.dropped);
            let rows: Vec<WireDailyBar> = parsed.rows.iter().map(WireDailyBar::from).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::Daily { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::IndexMinute { code, base } => {
            let index = parse_index_code(&code)?;
            let base = parse_date(&base, "base")?;
            let req = IndexMinuteChart::new(index, Period::M1, base).expect("M1은 분봉 주기다");
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = parse_history_minute_bars(paged.body);
            let dropped = chart_dropped(index.as_str(), parsed.dropped);
            let rows: Vec<WireMinuteBar> = parsed.rows.iter().map(|(day, bar)| WireMinuteBar::from((*day, bar))).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::Minute { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::InvestorHistory { code, venue, dt, side, unit } => {
            let stock = parse_stock_code(&code)?;
            let dt = parse_date(&dt, "dt")?;
            let req = StockInvestorChart::new(stock, venue.into(), dt, side.into(), unit.into());
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = paged.body.parse_rows(side.into(), unit.into());
            let dropped = history_dropped(stock.as_str(), parsed.dropped);
            let rows: Vec<WireInvestorDay> = parsed.rows.iter().map(WireInvestorDay::from).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::InvestorHistory { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::InvestorAfterClose { market, venue, day, side, unit } => {
            let day = parse_date(&day, "day")?;
            let req = AfterCloseInvestorTrade::new(market.into(), venue.into(), side.into(), unit.into());
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = paged.body.parse_rows(day, side.into(), unit.into());
            let dropped = history_dropped("ka10066", parsed.dropped);
            let rows: Vec<WireStockInvestorDay> = parsed.rows.iter().map(|(stock, row)| WireStockInvestorDay::from((*stock, row))).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::InvestorAfterClose { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::ProgramDaily { market, venue, dt } => {
            let dt = parse_date(&dt, "dt")?;
            let req = StockProgramStatus::new(dt, market.into(), venue.into());
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = paged.body.parse_rows(dt);
            let dropped = history_dropped("ka90004", parsed.dropped);
            let rows: Vec<WireStockProgramDay> = parsed.rows.iter().map(|(stock, row)| WireStockProgramDay::from((*stock, row))).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::ProgramDaily { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::ForeignHolding { code } => {
            let stock = parse_stock_code(&code)?;
            let req = StockForeignHoldings::new(stock);
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = paged.body.parse_history_rows();
            let dropped = history_dropped(stock.as_str(), parsed.dropped);
            let rows: Vec<WireForeignHoldingDay> = parsed.rows.iter().map(WireForeignHoldingDay::from).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::ForeignHolding { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
        HistoryRequestKind::CreditBalance { code, qry_dt } => {
            let stock = parse_stock_code(&code)?;
            let qry_dt = parse_date(&qry_dt, "qry_dt")?;
            let req = DailyStockPrice::new(stock, qry_dt);
            let paged = pool.page(&req, cursor, Priority::Background, MergeScope::default()).await.map_err(|error| AnswerError::from_pool_with_report(&pool, error))?;
            let parsed = paged.body.parse_credit_rows();
            let dropped = history_dropped(stock.as_str(), parsed.dropped);
            let rows: Vec<WireCreditDay> = parsed.rows.iter().map(WireCreditDay::from).collect();
            let raw_row_count = rows.len() + dropped.len();
            HistoryFetchResponse {
                payload: HistoryPayload::CreditBalance { rows, empty_response: parsed.empty_response },
                dropped,
                raw_row_count,
                next: wire_cursor(&pool, paged.next),
            }
        }
    };
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use futures::future::BoxFuture;
    use rest_pool::{LaneSpec, PoolSettings};
    use serde_json::json;
    use server::clock::{Clock, kst};
    use server::instance::InstanceLock;
    use server::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
    use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
    use tokio::net::UnixListener;
    use tokio::sync::watch;

    use super::*;
    use crate::history::client::{FetchError, HistoryClient};
    use crate::history::wire::{WireInvestorSide, WireInvestorUnit, WireMarket, WireVenue};

    fn make_lane(root: &Path, name: &str) -> LaneSpec {
        let token_path = root.join(name).join("token.json");
        let credential = credential_id(&format!("FAKE-APPKEY-{name}"));
        let lock = InstanceLock::acquire(&token_path.with_file_name("collector.lock")).unwrap();
        let saved = Saved {
            credential: Some(credential.clone()),
            token: Some(SavedToken {
                value: format!("FAKE-TOKEN-{name}"),
                expires_dt: "20991231000000".to_owned(),
                issued_at: 1_796_000_000,
            }),
            last_request_at: 1_796_000_000,
            ..Saved::default()
        };
        TokenFile::new(token_path.clone(), &lock).save(&saved).unwrap();
        LaneSpec { name: name.to_owned(), token_path, credential }
    }

    fn spawn_answer_server(pool: Arc<RestPool>, socket: &Path) -> tokio::task::JoinHandle<()> {
        let listener = UnixListener::bind(socket).unwrap();
        let app = router(pool);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        })
    }

    struct RecordedCall {
        api_id: String,
        token: String,
        next_key: Option<String>,
    }

    struct ContinuationTransport {
        calls: Mutex<Vec<RecordedCall>>,
    }

    impl Transport for ContinuationTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let token = request.token.map(|t| t.expose().clone()).unwrap_or_default();
            let next_key = request.cont.as_ref().map(|c| c.as_str().to_owned());
            let api_id = request.api_id.as_str().to_owned();
            self.calls.lock().unwrap().push(RecordedCall { api_id, token, next_key: next_key.clone() });
            let response = match next_key.as_deref() {
                None => HttpResponse {
                    status: 200,
                    next_key: Some("CONT-PAGE-2".to_owned()),
                    body: json!({
                        "return_code": 0,
                        "return_msg": "정상",
                        "stk_dt_pole_chart_qry": [
                            {"dt": "20261106", "open_pric": "1000", "high_pric": "1200", "low_pric": "900", "cur_prc": "1100", "trde_qty": "50", "trde_prica": "5"}
                        ]
                    })
                    .to_string(),
                },
                Some("CONT-PAGE-2") => HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({
                        "return_code": 0,
                        "return_msg": "정상",
                        "stk_dt_pole_chart_qry": [
                            {"dt": "20261105", "open_pric": "950", "high_pric": "1050", "low_pric": "900", "cur_prc": "1000", "trde_qty": "40", "trde_prica": "4"}
                        ]
                    })
                    .to_string(),
                },
                Some(other) => panic!("unexpected next_key: {other}"),
            };
            Box::pin(async move { Ok(response) })
        }
    }

    #[tokio::test]
    async fn continuation_cursor_pins_page_two_to_same_lane() {
        let root = tempfile::Builder::new().prefix("vh").tempdir_in("/tmp").unwrap();
        let lanes = vec![make_lane(root.path(), "collect-01"), make_lane(root.path(), "collect-02")];
        let transport = Arc::new(ContinuationTransport { calls: Mutex::new(Vec::new()) });
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 21, 0, 0));
        let pool = Arc::new(RestPool::new(lanes, transport.clone(), clock, PoolSettings::default()));
        pool.refresh_tokens();

        let socket = root.path().join("query.sock");
        let server_task = spawn_answer_server(pool, &socket);
        let client = HistoryClient::new(socket);

        let page1_req = HistoryFetchRequest {
            kind: HistoryRequestKind::Daily { code: "005930".to_owned(), venue: WireVenue::Combined, base: "20261106".to_owned() },
            cursor: None,
        };
        let page1 = client.fetch(&page1_req).await.unwrap();
        let next_cursor = page1.next.clone().expect("page 1 returns continuation cursor");
        assert_eq!(next_cursor.cont, "CONT-PAGE-2");

        let page2_req = HistoryFetchRequest {
            kind: page1_req.kind,
            cursor: Some(next_cursor),
        };
        let page2 = client.fetch(&page2_req).await.unwrap();
        assert!(page2.next.is_none());

        let calls = transport.calls.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].api_id, "ka10081");
        assert_eq!(calls[1].api_id, "ka10081");
        assert_eq!(calls[0].token, calls[1].token, "continuation must reuse page 1 lane token");
        assert_eq!(calls[0].next_key, None);
        assert_eq!(calls[1].next_key.as_deref(), Some("CONT-PAGE-2"));
        server_task.abort();
    }

    struct CoolingTransport {
        attempts: AtomicUsize,
    }

    impl Transport for CoolingTransport {
        fn send(&self, _request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let attempt = self.attempts.fetch_add(1, Ordering::SeqCst);
            let response = if attempt == 0 {
                HttpResponse { status: 503, next_key: None, body: "<html>maintenance</html>".to_owned() }
            } else {
                HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({
                        "return_code": 0,
                        "return_msg": "정상",
                        "stk_frgnr": [
                            {"dt": "20261106", "poss_stkcnt": "+5000", "wght": "45.93"}
                        ]
                    })
                    .to_string(),
                }
            };
            Box::pin(async move { Ok(response) })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn cooling_retry_waits_for_lane_cooldown_and_succeeds() {
        let root = tempfile::Builder::new().prefix("vh").tempdir_in("/tmp").unwrap();
        let lanes = vec![make_lane(root.path(), "collect-01")];
        let transport = Arc::new(CoolingTransport { attempts: AtomicUsize::new(0) });
        let start = kst(KstDate::new(2026, 11, 9).unwrap(), 21, 0, 0);
        let clock = Clock::fake(start);
        let pool = Arc::new(RestPool::new(lanes, transport.clone(), clock.clone(), PoolSettings::default()));
        pool.refresh_tokens();

        let socket = root.path().join("query.sock");
        let server_task = spawn_answer_server(pool.clone(), &socket);
        let client = HistoryClient::new(socket);

        let req = HistoryFetchRequest {
            kind: HistoryRequestKind::ForeignHolding { code: "005930".to_owned() },
            cursor: None,
        };

        let first_err = client.fetch(&req).await.unwrap_err();
        assert!(matches!(first_err, FetchError::Failed(_) | FetchError::Cooling { .. }), "{first_err:?}");

        let cooling_err = client.fetch(&req).await.unwrap_err();
        assert!(matches!(cooling_err, FetchError::Cooling { retry_at: Some(_), .. }), "{cooling_err:?}");

        let (_tx, mut shutdown) = watch::channel(false);
        let recovered = client.fetch_with_cooling_retry(&req, &clock, &mut shutdown, 4).await.unwrap();
        assert!(clock.now().unix() > start.unix());
        assert_eq!(recovered.raw_row_count, 1);
        match recovered.payload {
            HistoryPayload::ForeignHolding { rows, empty_response } => {
                assert!(!empty_response);
                assert_eq!(rows.len(), 1);
                assert_eq!(rows[0].shares, 5_000);
                assert_eq!(rows[0].weight_bp, 4_593);
            }
            other => panic!("unexpected payload: {other:?}"),
        }
        server_task.abort();
    }

    struct AllKindsTransport {
        seen_api_ids: Mutex<Vec<String>>,
    }

    impl Transport for AllKindsTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let api_id = request.api_id.as_str().to_owned();
            self.seen_api_ids.lock().unwrap().push(api_id.clone());
            let body = match api_id.as_str() {
                "ka10081" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "stk_dt_pole_chart_qry": [{"dt": "20261106", "open_pric": "1000", "high_pric": "1200", "low_pric": "900", "cur_prc": "1100", "trde_qty": "50", "trde_prica": "5"}]
                }),
                "ka10080" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "stk_min_pole_chart_qry": [{"cntr_tm": "20261106090100", "open_pric": "1000", "high_pric": "1100", "low_pric": "900", "cur_prc": "1050", "trde_qty": "10", "trde_prica": "1"}]
                }),
                "ka20006" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "inds_dt_pole_qry": [{"dt": "20261106", "open_pric": "250000", "high_pric": "255000", "low_pric": "249000", "cur_prc": "253000", "trde_qty": "1000", "trde_prica": "200"}]
                }),
                "ka20005" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "inds_min_pole_qry": [{"cntr_tm": "20261106090100", "open_pric": "250000", "high_pric": "251000", "low_pric": "249500", "cur_prc": "250500", "trde_qty": "100", "trde_prica": ""}]
                }),
                "ka10060" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "stk_invsr_orgn_chart": [{"dt": "20261106", "ind_invsr": "10", "frgnr_invsr": "20", "orgn": "30"}]
                }),
                "ka10066" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "opaf_invsr_trde": [{"stk_cd": "005930_AL", "ind_invsr": "10", "frgnr_invsr": "20"}]
                }),
                "ka90004" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "stk_prm_trde_prst": [{"stk_cd": "005930_AL", "buy_cntr_qty": "2", "buy_cntr_amt": "3", "sel_cntr_qty": "4", "sel_cntr_amt": "5"}]
                }),
                "ka10008" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "stk_frgnr": [{"dt": "20261106", "poss_stkcnt": "5000", "wght": "45.93"}]
                }),
                "ka10086" => json!({
                    "return_code": 0, "return_msg": "정상",
                    "daly_stkpc": [{"date": "20261106", "crd_remn_rt": "1.25"}]
                }),
                other => panic!("unexpected api_id: {other}"),
            };
            Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body: body.to_string() }) })
        }
    }

    #[tokio::test]
    async fn router_handles_all_nine_request_kinds() {
        let root = tempfile::Builder::new().prefix("vh").tempdir_in("/tmp").unwrap();
        let lanes = vec![make_lane(root.path(), "collect-01")];
        let transport = Arc::new(AllKindsTransport { seen_api_ids: Mutex::new(Vec::new()) });
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 21, 0, 0));
        let settings = PoolSettings { total_per_second: None, ..PoolSettings::default() };
        let pool = Arc::new(RestPool::new(lanes, transport.clone(), clock, settings));
        pool.refresh_tokens();

        let socket = root.path().join("query.sock");
        let server_task = spawn_answer_server(pool, &socket);
        let client = HistoryClient::new(socket).with_timeout(Duration::from_secs(10));

        let requests = vec![
            HistoryRequestKind::Daily { code: "005930".to_owned(), venue: WireVenue::Combined, base: "20261106".to_owned() },
            HistoryRequestKind::Minute { code: "005930".to_owned(), venue: WireVenue::Krx, base: "20261106".to_owned() },
            HistoryRequestKind::IndexDaily { code: "001".to_owned(), base: "20261106".to_owned() },
            HistoryRequestKind::IndexMinute { code: "001".to_owned(), base: "20261106".to_owned() },
            HistoryRequestKind::InvestorHistory {
                code: "005930".to_owned(),
                venue: WireVenue::Combined,
                dt: "20261106".to_owned(),
                side: WireInvestorSide::Buy,
                unit: WireInvestorUnit::Amount,
            },
            HistoryRequestKind::InvestorAfterClose {
                market: WireMarket::Kospi,
                venue: WireVenue::Krx,
                day: "20261106".to_owned(),
                side: WireInvestorSide::Sell,
                unit: WireInvestorUnit::Quantity,
            },
            HistoryRequestKind::ProgramDaily { market: WireMarket::Kospi, venue: WireVenue::Combined, dt: "20261106".to_owned() },
            HistoryRequestKind::ForeignHolding { code: "005930".to_owned() },
            HistoryRequestKind::CreditBalance { code: "005930".to_owned(), qry_dt: "20261106".to_owned() },
        ];

        for kind in requests {
            let reply = client.fetch(&HistoryFetchRequest { kind, cursor: None }).await.unwrap();
            assert_eq!(reply.raw_row_count, 1);
            assert!(reply.dropped.is_empty());
        }

        let seen = transport.seen_api_ids.lock().unwrap().clone();
        assert_eq!(seen, ["ka10081", "ka10080", "ka20006", "ka20005", "ka10060", "ka10066", "ka90004", "ka10008", "ka10086"]);
        server_task.abort();
    }

    struct ErrorTransport;

    impl Transport for ErrorTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let body = if request.api_id.as_str() == "ka10008" {
                HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 2, "return_msg": "[1901:종목코드 오류]"}).to_string(),
                }
            } else {
                HttpResponse {
                    status: 429,
                    next_key: None,
                    body: json!({"return_code": 5, "return_msg": "[1701:일일 조회 한도를 초과했습니다]"}).to_string(),
                }
            };
            Box::pin(async move { Ok(body) })
        }
    }

    #[tokio::test]
    async fn maps_unknown_lane_unknown_symbol_cooling_and_daily_limit_errors() {
        let root = tempfile::Builder::new().prefix("vh").tempdir_in("/tmp").unwrap();
        let lanes = vec![make_lane(root.path(), "collect-01")];
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 21, 0, 0));
        let pool = Arc::new(RestPool::new(lanes, Arc::new(ErrorTransport), clock, PoolSettings::default()));
        pool.refresh_tokens();

        let socket = root.path().join("query.sock");
        let server_task = spawn_answer_server(pool, &socket);
        let client = HistoryClient::new(socket);

        let lost_lane = client
            .fetch(&HistoryFetchRequest {
                kind: HistoryRequestKind::ForeignHolding { code: "005930".to_owned() },
                cursor: Some(HistoryCursor { cont: "abc".to_owned(), lane: "missing-lane".to_owned() }),
            })
            .await
            .unwrap_err();
        assert!(matches!(lost_lane, FetchError::LaneLost(_)), "{lost_lane:?}");

        let unknown = client
            .fetch(&HistoryFetchRequest {
                kind: HistoryRequestKind::ForeignHolding { code: "005930".to_owned() },
                cursor: None,
            })
            .await
            .unwrap_err();
        assert_eq!(unknown, FetchError::UnknownSymbol);

        let limited = client
            .fetch(&HistoryFetchRequest {
                kind: HistoryRequestKind::CreditBalance { code: "005930".to_owned(), qry_dt: "20261106".to_owned() },
                cursor: None,
            })
            .await
            .unwrap_err();
        assert!(matches!(limited, FetchError::Cooling { retry_at: Some(_), .. }), "{limited:?}");

        let failure = server::kiwoom::error::judge(
            server::kiwoom::api::ApiId::Ka10008,
            429,
            r#"{"return_code":5,"return_msg":"[1701:일일 조회 한도 초과]"}"#,
        )
        .unwrap_err();
        let response = AnswerError::from_pool(PoolError::Kiwoom(server::kiwoom::rest::KiwoomError::Failed(failure))).into_response();
        assert_eq!(
            response.headers().get(ERROR_KIND_HEADER).and_then(|value| value.to_str().ok()),
            Some(ERROR_KIND_DAILY_LIMIT)
        );
        server_task.abort();
    }
}
