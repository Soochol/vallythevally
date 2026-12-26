use std::fmt;
use std::time::Duration;

use browser_contract::UnixSeconds;
use browser_contract::market_overview::{GlobalIndexId, UsIndexFuturesId};
use domain::{KstDate, KstTime};
use serde::Deserialize;
use tokio::time::Instant;

use crate::market_calendar::zone::Zone;

pub const DEFAULT_YAHOO_BASE_URL: &str = "https://query1.finance.yahoo.com";
const USER_AGENT: &str = "Mozilla/5.0";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const FUTURE_SKEW_SECS: i64 = 300;
const FUTURES_DAY_LEAD_SECS: i64 = 6 * 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Target<Id> {
    pub id: Id,
    pub symbol: &'static str,
    pub exchange: &'static str,
}

pub const FUTURES: [Target<UsIndexFuturesId>; 4] = [
    Target { id: UsIndexFuturesId::Nasdaq100, symbol: "NQ=F", exchange: "CME" },
    Target { id: UsIndexFuturesId::Sp500, symbol: "ES=F", exchange: "CME" },
    Target { id: UsIndexFuturesId::Dow, symbol: "YM=F", exchange: "CBT" },
    Target { id: UsIndexFuturesId::Russell2000, symbol: "RTY=F", exchange: "CME" },
];

pub const SPOTS: [Target<GlobalIndexId>; 6] = [
    Target { id: GlobalIndexId::Nasdaq, symbol: "^IXIC", exchange: "NIM" },
    Target { id: GlobalIndexId::Sp500, symbol: "^GSPC", exchange: "SNP" },
    Target { id: GlobalIndexId::Dow, symbol: "^DJI", exchange: "DJI" },
    Target { id: GlobalIndexId::Sox, symbol: "^SOX", exchange: "NIM" },
    Target { id: GlobalIndexId::Russell2000, symbol: "^RUT", exchange: "WCB" },
    Target { id: GlobalIndexId::Vix, symbol: "^VIX", exchange: "CXI" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Market {
    Futures,
    Spot,
}

impl Market {
    fn instrument_type(self) -> &'static str {
        match self {
            Market::Futures => "FUTURE",
            Market::Spot => "INDEX",
        }
    }

    pub fn trading_day(self, at: UnixSeconds) -> KstDate {
        let lead = match self {
            Market::Futures => FUTURES_DAY_LEAD_SECS,
            Market::Spot => 0,
        };
        Zone::NewYork.local(KstTime::from_unix(at.0 + lead)).0
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Reading {
    pub price: f64,
    pub previous: f64,
    pub as_of: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq)]
pub enum FetchError {
    Throttled(u16),
    Status(u16),
    Transport(String),
    Invalid(String),
}

impl FetchError {
    pub fn asks_to_back_off(&self) -> bool {
        match self {
            FetchError::Throttled(_) => true,
            FetchError::Status(status) => *status >= 500,
            FetchError::Transport(_) | FetchError::Invalid(_) => false,
        }
    }
}

impl fmt::Display for FetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FetchError::Throttled(status) => write!(f, "호출 제한 응답 {status}"),
            FetchError::Status(status) => write!(f, "HTTP {status}"),
            FetchError::Transport(message) => write!(f, "전송 실패: {message}"),
            FetchError::Invalid(message) => write!(f, "응답 검증 실패: {message}"),
        }
    }
}

#[derive(Deserialize)]
struct ChartReply {
    chart: Chart,
}

#[derive(Deserialize)]
struct Chart {
    result: Option<Vec<ChartResult>>,
}

#[derive(Deserialize)]
struct ChartResult {
    meta: ChartMeta,
    timestamp: Option<Vec<i64>>,
    indicators: Option<Indicators>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChartMeta {
    symbol: Option<String>,
    exchange_name: Option<String>,
    instrument_type: Option<String>,
    regular_market_price: Option<f64>,
    chart_previous_close: Option<f64>,
    previous_close: Option<f64>,
    regular_market_time: Option<i64>,
}

#[derive(Deserialize)]
struct Indicators {
    quote: Vec<BarSeries>,
}

#[derive(Deserialize)]
struct BarSeries {
    #[serde(default)]
    close: Vec<Option<f64>>,
}

fn positive(value: Option<f64>, name: &str) -> Result<f64, FetchError> {
    value.filter(|v| v.is_finite() && *v > 0.0).ok_or_else(|| FetchError::Invalid(format!("{name} 값이 없거나 양수가 아닙니다")))
}

pub(super) fn rounded(value: f64, places: i32) -> f64 {
    let scale = 10f64.powi(places);
    (value * scale).round() / scale
}

fn parse_result<Id>(market: Market, target: Target<Id>, body: &[u8]) -> Result<ChartResult, FetchError> {
    let reply: ChartReply = serde_json::from_slice(body).map_err(|error| FetchError::Invalid(format!("JSON이 아닙니다: {error}")))?;
    let result = reply.chart.result.and_then(|results| results.into_iter().next()).ok_or_else(|| FetchError::Invalid("결과가 비어 있습니다".to_owned()))?;
    let meta = &result.meta;
    if meta.symbol.as_deref() != Some(target.symbol) {
        return Err(FetchError::Invalid(format!("종목이 다릅니다: {:?}", meta.symbol)));
    }
    if meta.instrument_type.as_deref() != Some(market.instrument_type()) {
        return Err(FetchError::Invalid(format!("상품 종류가 다릅니다: {:?}", meta.instrument_type)));
    }
    if meta.exchange_name.as_deref() != Some(target.exchange) {
        return Err(FetchError::Invalid(format!("거래소가 다릅니다: {:?}", meta.exchange_name)));
    }
    Ok(result)
}

pub fn parse_reading<Id>(market: Market, target: Target<Id>, body: &[u8], now: i64) -> Result<Reading, FetchError> {
    let meta = parse_result(market, target, body)?.meta;
    let price = positive(meta.regular_market_price, "현재가")?;
    let previous = positive(meta.chart_previous_close.or(meta.previous_close), "전일 기준가")?;
    let as_of = meta.regular_market_time.filter(|time| *time > 0 && *time <= now + FUTURE_SKEW_SECS).ok_or_else(|| FetchError::Invalid(format!("거래소 시각이 올바르지 않습니다: {:?}", meta.regular_market_time)))?;
    Ok(Reading { price, previous, as_of: UnixSeconds(as_of) })
}

pub fn parse_previous_close<Id>(market: Market, target: Target<Id>, body: &[u8], trading_day: KstDate) -> Result<f64, FetchError> {
    let result = parse_result(market, target, body)?;
    let closes = result.indicators.and_then(|indicators| indicators.quote.into_iter().next()).map(|series| series.close).unwrap_or_default();
    result
        .timestamp
        .unwrap_or_default()
        .into_iter()
        .zip(closes)
        .filter(|(at, _)| market.trading_day(UnixSeconds(*at)) < trading_day)
        .filter_map(|(at, close)| Some((at, positive(close, "종가").ok()?)))
        .max_by_key(|(at, _)| *at)
        .map(|(_, close)| rounded(close, 2))
        .ok_or_else(|| FetchError::Invalid("직전 거래일 종가가 없습니다".to_owned()))
}

pub struct YahooClient {
    http: reqwest::Client,
    base_url: String,
    spacing: Duration,
    last_call: Option<Instant>,
}

impl YahooClient {
    pub fn new(base_url: String, spacing: Duration) -> Result<YahooClient, reqwest::Error> {
        let http = reqwest::Client::builder().user_agent(USER_AGENT).timeout(REQUEST_TIMEOUT).build()?;
        Ok(YahooClient { http, base_url: base_url.trim_end_matches('/').to_owned(), spacing, last_call: None })
    }

    pub async fn fetch<Id>(&mut self, market: Market, target: Target<Id>, now: i64) -> Result<Reading, FetchError> {
        let body = self.chart(target.symbol, "1d").await?;
        parse_reading(market, target, &body, now)
    }

    pub async fn fetch_previous_close<Id>(&mut self, market: Market, target: Target<Id>, trading_day: KstDate) -> Result<f64, FetchError> {
        let body = self.chart(target.symbol, "5d").await?;
        parse_previous_close(market, target, &body, trading_day)
    }

    async fn chart(&mut self, symbol: &str, range: &str) -> Result<Vec<u8>, FetchError> {
        if let Some(last) = self.last_call {
            tokio::time::sleep_until(last + self.spacing).await;
        }
        let reply = self.send(symbol, range).await;
        self.last_call = Some(Instant::now());
        reply
    }

    async fn send(&self, symbol: &str, range: &str) -> Result<Vec<u8>, FetchError> {
        let url = format!("{}/v8/finance/chart/{symbol}", self.base_url);
        let response = self.http.get(url).query(&[("interval", "1d"), ("range", range)]).send().await.map_err(|error| FetchError::Transport(error.without_url().to_string()))?;
        let status = response.status();
        if status.as_u16() == 429 {
            return Err(FetchError::Throttled(429));
        }
        if !status.is_success() {
            return Err(FetchError::Status(status.as_u16()));
        }
        let body = response.bytes().await.map_err(|error| FetchError::Transport(error.without_url().to_string()))?;
        Ok(body.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use market_time::kst;
    use serde_json::json;

    const NOW: i64 = 1_797_817_348;

    fn reply(symbol: &str, exchange: &str, price: f64, previous: Option<f64>, time: i64) -> Vec<u8> {
        serde_json::to_vec(&json!({"chart": {"result": [{"meta": {
            "symbol": symbol, "exchangeName": exchange, "instrumentType": "FUTURE",
            "regularMarketPrice": price, "chartPreviousClose": previous, "regularMarketTime": time,
            "shortName": "Nasdaq 100 Mar 27"
        }}], "error": null}}))
        .unwrap()
    }

    fn vix_bars(bars: &[(i64, Option<f64>)]) -> Vec<u8> {
        serde_json::to_vec(&json!({"chart": {"result": [{
            "meta": {"symbol": "^VIX", "exchangeName": "CXI", "instrumentType": "INDEX"},
            "timestamp": bars.iter().map(|(at, _)| *at).collect::<Vec<_>>(),
            "indicators": {"quote": [{"close": bars.iter().map(|(_, close)| *close).collect::<Vec<_>>()}]}
        }]}}))
        .unwrap()
    }

    fn day(day: u8) -> KstDate {
        KstDate::new(2026, 12, day).unwrap()
    }

    #[test]
    fn reads_price_previous_close_and_exchange_time() {
        let reading = parse_reading(Market::Futures, FUTURES[0], &reply("NQ=F", "CME", 28043.0, Some(28118.25), NOW - 628), NOW).unwrap();
        assert_eq!(reading, Reading { price: 28043.0, previous: 28118.25, as_of: UnixSeconds(NOW - 628) });
    }

    #[test]
    fn falls_back_to_previous_close_when_chart_previous_close_is_missing() {
        let body = serde_json::to_vec(&json!({"chart": {"result": [{"meta": {
            "symbol": "RTY=F", "exchangeName": "CME", "instrumentType": "FUTURE",
            "regularMarketPrice": 2705.2, "previousClose": 2707.4, "regularMarketTime": NOW - 600
        }}]}}))
        .unwrap();
        assert_eq!(parse_reading(Market::Futures, FUTURES[3], &body, NOW).unwrap().previous, 2707.4);
    }

    #[test]
    fn rejects_replies_that_do_not_describe_the_requested_index() {
        let cases = [
            reply("ES=F", "CME", 7370.25, Some(7372.0), NOW - 600),
            reply("NQ=F", "NYB", 28043.0, Some(28118.25), NOW - 600),
            reply("NQ=F", "CME", 28043.0, None, NOW - 600),
            reply("NQ=F", "CME", 0.0, Some(28118.25), NOW - 600),
            reply("NQ=F", "CME", 28043.0, Some(28118.25), NOW + 3600),
            b"{broken".to_vec(),
            serde_json::to_vec(&json!({"chart": {"result": null, "error": {"code": "Not Found"}}})).unwrap(),
        ];
        for body in cases {
            assert!(matches!(parse_reading(Market::Futures, FUTURES[0], &body, NOW), Err(FetchError::Invalid(_))));
        }
        let wrong_type = reply("NQ=F", "CME", 28043.0, Some(28118.25), NOW - 600);
        assert!(matches!(parse_reading(Market::Spot, FUTURES[0], &wrong_type, NOW), Err(FetchError::Invalid(_))));
        assert!(matches!(parse_previous_close(Market::Spot, SPOTS[1], &vix_bars(&[(1_798_012_800, Some(15.68))]), day(24)), Err(FetchError::Invalid(_))));
    }

    #[test]
    fn previous_close_is_the_latest_bar_before_the_trading_day_skipping_empty_bars() {
        let bars = vix_bars(&[
            (1_797_926_400, Some(17.350000381469727)),
            (1_798_012_800, Some(15.680000305175781)),
            (1_798_099_200, Some(14.819999694824219)),
            (1_798_185_600, None),
        ]);
        let close_before = |trading_day| parse_previous_close(Market::Spot, SPOTS[5], &bars, trading_day);
        assert_eq!(close_before(day(24)), Ok(15.68));
        assert_eq!(close_before(day(26)), Ok(14.82));
        assert!(matches!(close_before(day(22)), Err(FetchError::Invalid(_))));
    }

    #[test]
    fn a_futures_trading_day_starts_at_six_in_the_evening_in_new_york() {
        let at = |date: u8, hour: u32, minute: u32| UnixSeconds(kst(day(date), hour, minute, 0).unix());
        assert_eq!(Market::Futures.trading_day(at(22, 7, 59)), day(21));
        assert_eq!(Market::Futures.trading_day(at(22, 8, 0)), day(22));
        assert_eq!(Market::Futures.trading_day(at(21, 8, 0)), day(21));
        assert_eq!(Market::Spot.trading_day(at(22, 8, 0)), day(21));
    }

    #[test]
    fn throttle_and_server_errors_ask_to_back_off() {
        assert!(FetchError::Throttled(429).asks_to_back_off());
        assert!(FetchError::Status(503).asks_to_back_off());
        assert!(!FetchError::Status(404).asks_to_back_off());
        assert!(!FetchError::Invalid("x".to_owned()).asks_to_back_off());
    }
}
