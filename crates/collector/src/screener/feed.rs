use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{IndexCode, KstDate, KstTime, Period, StockCode, Symbol};
use futures::future::BoxFuture;
use reqwest::Url;
use serde::Serialize;
use serde::de::DeserializeOwned;
use server::api::{ApiError, ApiErrorCode, ApiErrorReason, BarsPage};
use server::bars::BarError;
use server::kiwoom::wire::{KrxDailyRow, KrxDayQuote};
use server::market_source::{ScreenerListing, SourceFailure};
use server::screener::feed::{CalendarUse, DailyCursor, DailyPage, MAX_HISTORY_PAGES, ScreenerFeed};
use server::screener::snapshot_row_to_day_quote;
use server::screener::store::DayBar;
use server::shared_data::{Board, DataKind, Loaded, SnapshotBody, SymbolsBody};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

use crate::query::screener_wire::{
    DAILY_PATH, DAY_QUOTES_PATH, DailyCursor as WireDailyCursor, DailyPage as WireDailyPage, DailyQuery, DayQuotesRequest, DayQuotesResponse, MAX_DAY_QUOTES,
};

const DEFAULT_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const CALENDAR_LIMIT: usize = 10;
const INDEX_PAGE_LIMIT: usize = 200;
const MAX_HTTP_BODY_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug)]
enum SocketHttpError {
    Unreachable(String),
    Protocol(String),
    Api(u16, ApiError),
    Status(u16, String),
}

fn decode_chunked(mut raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    while let Some(end) = raw.windows(2).position(|window| window == b"\r\n") {
        let header = std::str::from_utf8(&raw[..end]).map_err(|e| e.to_string())?;
        let size_hex = header.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_hex, 16).map_err(|e| e.to_string())?;
        raw = &raw[end + 2..];
        if size == 0 {
            return Ok(out);
        }
        if raw.len() < size + 2 {
            return Err("chunked 응답 본문이 잘렸습니다".to_owned());
        }
        out.extend_from_slice(&raw[..size]);
        raw = &raw[size + 2..];
    }
    Err("chunked 응답 끝을 찾지 못했습니다".to_owned())
}

async fn unix_http_request(socket: &Path, method: &str, target: &str, body: Option<&[u8]>, timeout: Duration) -> Result<(u16, Vec<u8>), SocketHttpError> {
    let call = async {
        let mut stream = UnixStream::connect(socket).await.map_err(|error| SocketHttpError::Unreachable(format!("조회 풀 소켓({})에 연결하지 못했습니다: {error}", socket.display())))?;
        let mut raw_request = format!("{method} {target} HTTP/1.1\r\nHost: query\r\nConnection: close\r\n");
        if let Some(bytes) = body {
            raw_request.push_str("Content-Type: application/json\r\n");
            raw_request.push_str(&format!("Content-Length: {}\r\n", bytes.len()));
        }
        raw_request.push_str("\r\n");
        stream.write_all(raw_request.as_bytes()).await.map_err(|error| SocketHttpError::Unreachable(format!("조회 풀 소켓에 요청을 쓰지 못했습니다: {error}")))?;
        if let Some(bytes) = body {
            stream.write_all(bytes).await.map_err(|error| SocketHttpError::Unreachable(format!("조회 풀 소켓에 본문을 쓰지 못했습니다: {error}")))?;
        }
        let mut reply = Vec::new();
        stream
            .take(MAX_HTTP_BODY_BYTES as u64)
            .read_to_end(&mut reply)
            .await
            .map_err(|error| SocketHttpError::Unreachable(format!("조회 풀 소켓 응답을 읽지 못했습니다: {error}")))?;
        let split = reply
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .ok_or_else(|| SocketHttpError::Protocol("조회 풀 HTTP 응답 구분자가 없습니다".to_owned()))?;
        let head = std::str::from_utf8(&reply[..split]).map_err(|error| SocketHttpError::Protocol(format!("조회 풀 HTTP 헤더가 UTF-8이 아닙니다: {error}")))?;
        let status: u16 = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .ok_or_else(|| SocketHttpError::Protocol("조회 풀 HTTP 상태 코드를 읽지 못했습니다".to_owned()))?;
        let chunked = head.lines().any(|line| {
            let lower = line.to_ascii_lowercase();
            lower.starts_with("transfer-encoding:") && lower.contains("chunked")
        });
        let payload = &reply[split + 4..];
        let decoded = if chunked {
            decode_chunked(payload).map_err(SocketHttpError::Protocol)?
        } else {
            payload.to_vec()
        };
        Ok((status, decoded))
    };
    tokio::time::timeout(timeout, call)
        .await
        .map_err(|_| SocketHttpError::Unreachable(format!("조회 풀 소켓({}) 응답이 시간 제한({}초)을 넘었습니다", socket.display(), timeout.as_secs())))?
}

fn target_with_query(path: &str, pairs: &[(&str, &str)]) -> String {
    let mut url = Url::parse(&format!("http://query{path}")).expect("내부 경로 URL");
    {
        let mut query = url.query_pairs_mut();
        for (k, v) in pairs {
            query.append_pair(k, v);
        }
    }
    match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_owned(),
    }
}

fn bar_error_of(error: SocketHttpError) -> BarError {
    match error {
        SocketHttpError::Unreachable(message) | SocketHttpError::Protocol(message) => BarError::Internal(message),
        SocketHttpError::Status(status, body) => BarError::Internal(format!("조회 풀 HTTP {status} 응답: {body}")),
        SocketHttpError::Api(_, api_err) => BarError::Source(SourceFailure::new(api_err.error.code, api_err.error.reason.unwrap_or(ApiErrorReason::UnknownFailure), api_err.error.message).retrying_at(api_err.error.retry_at.map(|ts| KstTime::from_unix(ts.0))).requiring_manual_action_if(api_err.error.manual_action_required).closed_as(api_err.error.link_closure)),
    }
}

pub struct QuerySocketFeed {
    query_socket: PathBuf,
    shared_dir: PathBuf,
    symbols: Board<SymbolsBody>,
    snapshots: Board<SnapshotBody>,
    http_timeout: Duration,
    last_unreachable: Mutex<Option<String>>,
}

impl QuerySocketFeed {
    pub fn new(query_socket: PathBuf, shared_dir: PathBuf) -> Self {
        Self {
            query_socket,
            shared_dir,
            symbols: Board::new(DataKind::Symbols),
            snapshots: Board::new(DataKind::SnapshotKrx),
            http_timeout: DEFAULT_HTTP_TIMEOUT,
            last_unreachable: Mutex::new(None),
        }
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.http_timeout = timeout;
        self
    }

    pub fn poll_shared(&self) {
        self.symbols.poll(&self.shared_dir);
        self.snapshots.poll(&self.shared_dir);
    }

    pub fn current_snapshot(&self) -> Option<Arc<Loaded<SnapshotBody>>> {
        self.snapshots.poll(&self.shared_dir);
        self.snapshots.current()
    }

    pub fn last_unreachable(&self) -> Option<String> {
        self.last_unreachable.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub async fn probe_reachable(&self) -> Result<(), String> {
        match UnixStream::connect(&self.query_socket).await {
            Ok(_) => {
                *self.last_unreachable.lock().unwrap_or_else(|p| p.into_inner()) = None;
                Ok(())
            }
            Err(error) => {
                let message = match error.kind() {
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => {
                        format!("조회 풀 소켓({})이 열려 있지 않습니다", self.query_socket.display())
                    }
                    _ => format!("조회 풀 소켓({})에 연결하지 못했습니다: {error}", self.query_socket.display()),
                };
                *self.last_unreachable.lock().unwrap_or_else(|p| p.into_inner()) = Some(message.clone());
                Err(message)
            }
        }
    }

    fn note_result<T>(&self, result: Result<T, SocketHttpError>) -> Result<T, SocketHttpError> {
        match &result {
            Err(SocketHttpError::Unreachable(message)) => {
                *self.last_unreachable.lock().unwrap_or_else(|p| p.into_inner()) = Some(message.clone());
            }
            _ => {
                *self.last_unreachable.lock().unwrap_or_else(|p| p.into_inner()) = None;
            }
        }
        result
    }

    async fn get_json<T: DeserializeOwned>(&self, target: &str) -> Result<T, SocketHttpError> {
        let (status, bytes) = self.note_result(unix_http_request(&self.query_socket, "GET", target, None, self.http_timeout).await)?;
        parse_http_json(status, &bytes)
    }

    async fn post_json<B: Serialize, T: DeserializeOwned>(&self, target: &str, body: &B) -> Result<T, SocketHttpError> {
        let payload = serde_json::to_vec(body).map_err(|error| SocketHttpError::Protocol(format!("요청 JSON 직렬화 실패: {error}")))?;
        let (status, bytes) = self.note_result(unix_http_request(&self.query_socket, "POST", target, Some(&payload), self.http_timeout).await)?;
        parse_http_json(status, &bytes)
    }
}

fn parse_http_json<T: DeserializeOwned>(status: u16, bytes: &[u8]) -> Result<T, SocketHttpError> {
    if (200..300).contains(&status) {
        return serde_json::from_slice(bytes).map_err(|error| SocketHttpError::Protocol(format!("조회 풀 JSON 응답을 읽지 못했습니다: {error}")));
    }
    if let Ok(api_err) = serde_json::from_slice::<ApiError>(bytes) {
        return Err(SocketHttpError::Api(status, api_err));
    }
    Err(SocketHttpError::Status(status, String::from_utf8_lossy(bytes).into_owned()))
}

impl ScreenerFeed for QuerySocketFeed {
    fn listing(&self) -> BoxFuture<'_, Result<Vec<ScreenerListing>, BarError>> {
        Box::pin(async move {
            self.symbols.poll(&self.shared_dir);
            let Some(loaded) = self.symbols.current() else {
                return Err(BarError::ListNotReady);
            };
            let directory = server::symbols::directory_of_body(&loaded.body);
            Ok(directory.screener_listing().to_vec())
        })
    }

    fn calendar(&self, _using: CalendarUse) -> BoxFuture<'_, Result<Vec<KstDate>, BarError>> {
        Box::pin(async move {
            let symbol = Symbol::Index(IndexCode::KOSPI).as_wire();
            let limit = CALENDAR_LIMIT.to_string();
            let target = target_with_query("/api/bars", &[("symbol", &symbol), ("period", Period::Day.as_wire()), ("limit", &limit)]);
            let page: BarsPage = self.get_json(&target).await.map_err(bar_error_of)?;
            let mut days: Vec<KstDate> = page
                .bars
                .iter()
                .chain(page.current.iter())
                .map(|bar| KstTime::from_unix(bar.t.0).kst_date())
                .collect();
            days.sort_unstable();
            days.dedup();
            Ok(days)
        })
    }

    fn index_closes_back_to(&self, code: IndexCode, stored_through: Option<KstDate>) -> BoxFuture<'_, Result<Vec<(KstDate, u64)>, BarError>> {
        Box::pin(async move {
            let symbol = Symbol::Index(code).as_wire();
            let limit = INDEX_PAGE_LIMIT.to_string();
            let mut closes = Vec::new();
            let mut before: Option<i64> = None;
            for _ in 0..MAX_HISTORY_PAGES {
                let before_text = before.map(|v| v.to_string());
                let mut pairs = vec![("symbol", symbol.as_str()), ("period", Period::Day.as_wire()), ("limit", limit.as_str())];
                if let Some(ref b) = before_text {
                    pairs.push(("before", b.as_str()));
                }
                let target = target_with_query("/api/bars", &pairs);
                let page: BarsPage = self.get_json(&target).await.map_err(bar_error_of)?;
                let mut page_days = Vec::with_capacity(page.bars.len() + usize::from(page.current.is_some()));
                for bar in page.bars.iter().chain(page.current.iter().filter(|_| before.is_none())) {
                    let day = KstTime::from_unix(bar.t.0).kst_date();
                    let close_centi = (bar.c * 100.0).round().max(0.0) as u64;
                    page_days.push((day, close_centi));
                }
                let reaches_stored = stored_through.is_some_and(|last| page_days.first().is_some_and(|(oldest, _)| *oldest <= last));
                let exhausted = page.bars.is_empty();
                closes.extend(page_days);
                before = page.next_before.map(|ts| ts.0);
                if reaches_stored || exhausted || before.is_none() {
                    closes.sort_by_key(|(day, _)| *day);
                    closes.dedup_by_key(|(day, _)| *day);
                    return Ok(closes);
                }
            }
            if code == IndexCode::KOSPI {
                return Err(BarError::Internal(format!("코스피 일봉이 {MAX_HISTORY_PAGES}페이지를 넘어 관측일 달력 받기를 멈췄습니다")));
            }
            closes.sort_by_key(|(day, _)| *day);
            closes.dedup_by_key(|(day, _)| *day);
            Ok(closes)
        })
    }

    fn day_quotes<'a>(&'a self, codes: &'a [StockCode], target: KstDate) -> BoxFuture<'a, Result<HashMap<StockCode, KrxDayQuote>, BarError>> {
        Box::pin(async move {
            if codes.is_empty() {
                return Ok(HashMap::new());
            }
            let wanted: HashSet<StockCode> = codes.iter().copied().collect();
            let mut quotes = HashMap::with_capacity(codes.len());
            self.snapshots.poll(&self.shared_dir);
            if let Some(loaded) = self.snapshots.current()
                && loaded.body.closing
            {
                for row in &loaded.body.stocks {
                    if let Some(q) = snapshot_row_to_day_quote(row)
                        && q.day == target
                        && wanted.contains(&q.code)
                    {
                        quotes.insert(q.code, q);
                    }
                }
            }
            let missing: Vec<StockCode> = codes.iter().copied().filter(|code| !quotes.contains_key(code)).collect();
            for chunk in missing.chunks(MAX_DAY_QUOTES) {
                let response: DayQuotesResponse = self.post_json(DAY_QUOTES_PATH, &DayQuotesRequest::from_codes(chunk)).await.map_err(bar_error_of)?;
                for row in response.quotes {
                    match KrxDayQuote::try_from(row) {
                        Ok(quote) => {
                            quotes.insert(quote.code, quote);
                        }
                        Err(error) => tracing::warn!(%error, "조회 풀 당일 시세 행을 읽지 못해 건너뜁니다"),
                    }
                }
            }
            Ok(quotes)
        })
    }

    fn daily_page<'a>(&'a self, code: StockCode, base: KstDate, cursor: Option<&'a DailyCursor>) -> BoxFuture<'a, Result<Option<DailyPage>, BarError>> {
        Box::pin(async move {
            let wire_cursor = cursor.and_then(|c| c.lane.as_ref().map(|lane| WireDailyCursor { cont: c.key.clone(), lane: lane.clone() }));
            let query = DailyQuery::new(code, base, wire_cursor);
            let mut pairs = vec![("code", query.code.as_str()), ("base", query.base.as_str())];
            if let (Some(cont), Some(lane)) = (query.cont.as_deref(), query.lane.as_deref()) {
                pairs.push(("cont", cont));
                pairs.push(("lane", lane));
            }
            let target = target_with_query(DAILY_PATH, &pairs);
            let page: WireDailyPage = match self.get_json(&target).await {
                Ok(page) => page,
                Err(SocketHttpError::Api(404, _)) => return Ok(None),
                Err(SocketHttpError::Api(_, api_err)) if api_err.error.code == ApiErrorCode::UnknownSymbol => return Ok(None),
                Err(error) => return Err(bar_error_of(error)),
            };
            let mut bars = Vec::with_capacity(page.bars.len());
            for raw in page.bars {
                match KrxDailyRow::try_from(raw) {
                    Ok(row) => bars.push(DayBar { day: row.day, ohlcv: row.ohlcv, traded: row.traded }),
                    Err(error) => tracing::warn!(code = code.as_str(), %error, "조회 풀 일봉 행을 읽지 못해 건너뜁니다"),
                }
            }
            let next = page.next.map(|cursor| DailyCursor::with_lane(cursor.cont, cursor.lane));
            Ok(Some(DailyPage { bars, next }))
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::extract::Json;
    use axum::routing::post;
    use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
    use server::kiwoom::wire::{KrxDayQuote, MillionWon, StockQuotesResponse, parse_krx_quotes};
    use server::screener::feed::ScreenerFeed;
    use server::screener::store::{DayBar, Write};
    use server::shared_data::{DataKind, Header, SnapshotBody, SnapshotRow, write_snapshot};
    use tokio::net::UnixListener;

    use super::QuerySocketFeed;
    use crate::query::screener_wire::{DAY_QUOTES_PATH, DayQuote, DayQuotesRequest, DayQuotesResponse};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    #[tokio::test]
    async fn closing_snapshot_matches_ka10095_write_and_only_missing_codes_call_day_quotes() {
        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        let target = day(2026, 11, 6);
        let c1 = StockCode::parse("005930").unwrap();
        let c2 = StockCode::parse("000660").unwrap();

        let header = Header::new(DataKind::SnapshotKrx, target, 1_793_977_200, 1_793_977_200, vec![]);
        let body = SnapshotBody {
            closing: true,
            requested: 1,
            missing: 0,
            stocks: vec![SnapshotRow {
                code: "005930".into(),
                day: "20261106".into(),
                current_won: 73_000,
                base_won: 71_000,
                open_won: 71_500,
                high_won: 73_500,
                low_won: 70_500,
                volume: 12_345_678,
                traded_million_won: 890_123,
                traded_at: Some(1_793_976_600),
            }],
            indices: vec![],
        };
        write_snapshot(&shared, header, body).unwrap();

        let ka10095_raw: StockQuotesResponse = serde_json::from_value(serde_json::json!({
            "atn_stk_infr": [{
                "stk_cd": "005930",
                "dt": "20261106",
                "cur_prc": "+73000",
                "base_pric": "71000",
                "open_pric": "+71500",
                "high_pric": "+73500",
                "low_pric": "-70500",
                "trde_qty": "12345678",
                "trde_prica": "890123",
                "cntr_tm": "153000"
            }]
        }))
        .unwrap();
        let expected_from_ka10095 = parse_krx_quotes(ka10095_raw)[0];

        let asked: Arc<Mutex<Vec<Vec<String>>>> = Arc::new(Mutex::new(Vec::new()));
        let asked_for_route = asked.clone();
        let socket_dir = tempfile::Builder::new().prefix("sf").tempdir_in("/tmp").unwrap();
        let socket_path = socket_dir.path().join("query.sock");
        let listener = UnixListener::bind(&socket_path).unwrap();
        let router = Router::new().route(
            DAY_QUOTES_PATH,
            post(move |Json(req): Json<DayQuotesRequest>| {
                let asked_for_route = asked_for_route.clone();
                async move {
                    asked_for_route.lock().unwrap().push(req.codes.clone());
                    let p = Price::from_centi(20_500_000).unwrap();
                    let quote = KrxDayQuote {
                        code: StockCode::parse("000660").unwrap(),
                        day: target,
                        ohlcv: Ohlcv::try_new(p, p, p, p, Volume(4_000)).unwrap(),
                        traded: MillionWon(800),
                        base: p,
                    };
                    Json(DayQuotesResponse { quotes: vec![DayQuote::from(quote)] })
                }
            }),
        );
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let feed = QuerySocketFeed::new(socket_path, shared);
        let quotes = feed.day_quotes(&[c1, c2], target).await.unwrap();
        server.abort();

        let snap_q = quotes[&c1];
        let snap_write = Write::Extend { code: c1, bars: vec![DayBar { day: snap_q.day, ohlcv: snap_q.ohlcv, traded: snap_q.traded }], reached_origin: false };
        let ka_write = Write::Extend { code: c1, bars: vec![DayBar { day: expected_from_ka10095.day, ohlcv: expected_from_ka10095.ohlcv, traded: expected_from_ka10095.traded }], reached_origin: false };
        assert_eq!(snap_write, ka_write);
        assert_eq!(snap_q.base, expected_from_ka10095.base);
        assert!(quotes.contains_key(&c2));
        assert_eq!(*asked.lock().unwrap(), vec![vec!["000660".to_owned()]]);
    }
}
