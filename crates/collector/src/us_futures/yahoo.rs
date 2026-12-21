use std::fmt;
use std::time::Duration;

use browser_contract::UnixSeconds;
use browser_contract::market_overview::{UsIndexFuturesId, UsIndexFuturesQuote};
use serde::Deserialize;

pub const DEFAULT_YAHOO_BASE_URL: &str = "https://query1.finance.yahoo.com";
const USER_AGENT: &str = "Mozilla/5.0";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const FUTURE_SKEW_SECS: i64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FuturesTarget {
    pub id: UsIndexFuturesId,
    pub symbol: &'static str,
    pub exchange: &'static str,
}

pub const TARGETS: [FuturesTarget; 4] = [
    FuturesTarget { id: UsIndexFuturesId::Nasdaq100, symbol: "NQ=F", exchange: "CME" },
    FuturesTarget { id: UsIndexFuturesId::Sp500, symbol: "ES=F", exchange: "CME" },
    FuturesTarget { id: UsIndexFuturesId::Dow, symbol: "YM=F", exchange: "CBT" },
    FuturesTarget { id: UsIndexFuturesId::Russell2000, symbol: "RTY=F", exchange: "CME" },
];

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

fn positive(value: Option<f64>, name: &str) -> Result<f64, FetchError> {
    value.filter(|v| v.is_finite() && *v > 0.0).ok_or_else(|| FetchError::Invalid(format!("{name} 값이 없거나 양수가 아닙니다")))
}

fn rounded(value: f64, places: i32) -> f64 {
    let scale = 10f64.powi(places);
    (value * scale).round() / scale
}

pub fn parse_quote(target: FuturesTarget, body: &[u8], now: i64) -> Result<UsIndexFuturesQuote, FetchError> {
    let reply: ChartReply = serde_json::from_slice(body).map_err(|error| FetchError::Invalid(format!("JSON이 아닙니다: {error}")))?;
    let meta = reply.chart.result.and_then(|results| results.into_iter().next()).map(|result| result.meta).ok_or_else(|| FetchError::Invalid("결과가 비어 있습니다".to_owned()))?;
    if meta.symbol.as_deref() != Some(target.symbol) {
        return Err(FetchError::Invalid(format!("종목이 다릅니다: {:?}", meta.symbol)));
    }
    if meta.instrument_type.as_deref() != Some("FUTURE") {
        return Err(FetchError::Invalid(format!("선물이 아닙니다: {:?}", meta.instrument_type)));
    }
    if meta.exchange_name.as_deref() != Some(target.exchange) {
        return Err(FetchError::Invalid(format!("거래소가 다릅니다: {:?}", meta.exchange_name)));
    }
    let price = positive(meta.regular_market_price, "현재가")?;
    let previous = positive(meta.chart_previous_close.or(meta.previous_close), "전일 정산가")?;
    let as_of = meta.regular_market_time.filter(|time| *time > 0 && *time <= now + FUTURE_SKEW_SECS).ok_or_else(|| FetchError::Invalid(format!("거래소 시각이 올바르지 않습니다: {:?}", meta.regular_market_time)))?;
    let change = price - previous;
    Ok(UsIndexFuturesQuote { id: target.id, price, change: rounded(change, 4), change_rate: rounded(change / previous * 100.0, 4), as_of: UnixSeconds(as_of) })
}

pub struct YahooClient {
    http: reqwest::Client,
    base_url: String,
}

impl YahooClient {
    pub fn new(base_url: String) -> Result<YahooClient, reqwest::Error> {
        let http = reqwest::Client::builder().user_agent(USER_AGENT).timeout(REQUEST_TIMEOUT).build()?;
        Ok(YahooClient { http, base_url: base_url.trim_end_matches('/').to_owned() })
    }

    pub async fn fetch(&self, target: FuturesTarget, now: i64) -> Result<UsIndexFuturesQuote, FetchError> {
        let url = format!("{}/v8/finance/chart/{}", self.base_url, target.symbol);
        let response = self.http.get(url).query(&[("interval", "1d"), ("range", "1d")]).send().await.map_err(|error| FetchError::Transport(error.without_url().to_string()))?;
        let status = response.status();
        if status.as_u16() == 429 {
            return Err(FetchError::Throttled(429));
        }
        if !status.is_success() {
            return Err(FetchError::Status(status.as_u16()));
        }
        let body = response.bytes().await.map_err(|error| FetchError::Transport(error.without_url().to_string()))?;
        parse_quote(target, &body, now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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

    #[test]
    fn parses_price_and_change_against_the_previous_settlement() {
        let quote = parse_quote(TARGETS[0], &reply("NQ=F", "CME", 28043.0, Some(28118.25), NOW - 628), NOW).unwrap();
        assert_eq!(quote.id, UsIndexFuturesId::Nasdaq100);
        assert_eq!(quote.price, 28043.0);
        assert_eq!(quote.change, -75.25);
        assert_eq!(quote.change_rate, -0.2676);
        assert_eq!(quote.as_of, UnixSeconds(NOW - 628));
    }

    #[test]
    fn mini_dow_is_listed_on_cbot() {
        let quote = parse_quote(TARGETS[2], &reply("YM=F", "CBT", 49972.0, Some(50003.0), NOW - 600), NOW).unwrap();
        assert_eq!(quote.change, -31.0);
        assert_eq!(quote.change_rate, -0.062);
    }

    #[test]
    fn falls_back_to_previous_close_when_chart_previous_close_is_missing() {
        let body = serde_json::to_vec(&json!({"chart": {"result": [{"meta": {
            "symbol": "RTY=F", "exchangeName": "CME", "instrumentType": "FUTURE",
            "regularMarketPrice": 2705.2, "previousClose": 2707.4, "regularMarketTime": NOW - 600
        }}]}}))
        .unwrap();
        let quote = parse_quote(TARGETS[3], &body, NOW).unwrap();
        assert_eq!(quote.change, -2.2);
    }

    #[test]
    fn rejects_replies_that_do_not_describe_the_requested_future() {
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
            assert!(matches!(parse_quote(TARGETS[0], &body, NOW), Err(FetchError::Invalid(_))));
        }
        let equity = serde_json::to_vec(&json!({"chart": {"result": [{"meta": {
            "symbol": "NQ=F", "exchangeName": "CME", "instrumentType": "EQUITY",
            "regularMarketPrice": 1.0, "chartPreviousClose": 1.0, "regularMarketTime": NOW
        }}]}}))
        .unwrap();
        assert!(matches!(parse_quote(TARGETS[0], &equity, NOW), Err(FetchError::Invalid(_))));
    }

    #[test]
    fn throttle_and_server_errors_ask_to_back_off() {
        assert!(FetchError::Throttled(429).asks_to_back_off());
        assert!(FetchError::Status(503).asks_to_back_off());
        assert!(!FetchError::Status(404).asks_to_back_off());
        assert!(!FetchError::Invalid("x".to_owned()).asks_to_back_off());
    }
}
