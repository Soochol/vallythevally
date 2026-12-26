use std::time::Duration;

use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming};
use domain::KstTime;
use reqwest::header::{COOKIE, SET_COOKIE};
use reqwest::{RequestBuilder, Response};
use serde_json::Value;

use super::zone::at;
use crate::us_futures::yahoo::{DEFAULT_YAHOO_BASE_URL, FetchError};

const OFFICIAL_COOKIE_URL: &str = "https://fc.yahoo.com";
const USER_AGENT: &str = "Mozilla/5.0";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const OFFICIAL_SPACING: Duration = Duration::from_secs(1);
const WON_PER_DOLLAR: u64 = 1_400;
const SOURCE: &str = "야후 파이낸스";

const COMPANIES: [(&str, &str); 40] = [
    ("AAPL", "애플"), ("MSFT", "마이크로소프트"), ("NVDA", "엔비디아"), ("GOOGL", "알파벳"), ("AMZN", "아마존"),
    ("META", "메타"), ("AVGO", "브로드컴"), ("TSLA", "테슬라"), ("BRK-B", "버크셔 해서웨이"), ("JPM", "JP모건"),
    ("LLY", "일라이 릴리"), ("WMT", "월마트"), ("V", "비자"), ("MA", "마스터카드"), ("ORCL", "오라클"),
    ("XOM", "엑슨모빌"), ("UNH", "유나이티드헬스"), ("COST", "코스트코"), ("NFLX", "넷플릭스"), ("JNJ", "존슨앤드존슨"),
    ("HD", "홈디포"), ("PG", "P&G"), ("ABBV", "애브비"), ("BAC", "뱅크오브아메리카"), ("KO", "코카콜라"),
    ("PLTR", "팔란티어"), ("AMD", "AMD"), ("CRM", "세일즈포스"), ("CSCO", "시스코"), ("GE", "GE 에어로스페이스"),
    ("MU", "마이크론"), ("QCOM", "퀄컴"), ("INTC", "인텔"), ("AMAT", "어플라이드 머티어리얼즈"), ("LRCX", "램리서치"),
    ("TXN", "텍사스 인스트루먼트"), ("ARM", "Arm"), ("ASML", "ASML"), ("TSM", "TSMC"), ("MRVL", "마벨"),
];

pub struct UsEarnings {
    http: reqwest::Client,
    cookie_url: String,
    query_url: String,
    spacing: Duration,
}

fn transport(error: reqwest::Error) -> FetchError {
    FetchError::Transport(error.without_url().to_string())
}

async fn send(request: RequestBuilder) -> Result<Response, FetchError> {
    request.send().await.map_err(transport)
}

async fn successful_body(request: RequestBuilder) -> Result<String, FetchError> {
    let response = send(request).await?;
    match response.status().as_u16() {
        429 => Err(FetchError::Throttled(429)),
        _ if !response.status().is_success() => Err(FetchError::Status(response.status().as_u16())),
        _ => response.text().await.map_err(transport),
    }
}

impl UsEarnings {
    pub fn new(cookie_url: String, query_url: String, spacing: Duration) -> Result<UsEarnings, reqwest::Error> {
        let http = reqwest::Client::builder().user_agent(USER_AGENT).timeout(REQUEST_TIMEOUT).redirect(reqwest::redirect::Policy::none()).build()?;
        Ok(UsEarnings { http, cookie_url, query_url: query_url.trim_end_matches('/').to_owned(), spacing })
    }

    pub fn official() -> Result<UsEarnings, reqwest::Error> {
        UsEarnings::new(OFFICIAL_COOKIE_URL.to_owned(), DEFAULT_YAHOO_BASE_URL.to_owned(), OFFICIAL_SPACING)
    }

    async fn cookie(&self) -> Result<String, FetchError> {
        let response = send(self.http.get(&self.cookie_url)).await?;
        let pairs: Vec<&str> = response.headers().get_all(SET_COOKIE).iter().filter_map(|value| value.to_str().ok()?.split(';').next()).collect();
        if pairs.is_empty() {
            return Err(FetchError::Invalid(format!("쿠키가 없습니다: HTTP {}", response.status().as_u16())));
        }
        Ok(pairs.join("; "))
    }

    pub async fn events(&self, now: KstTime) -> Result<Vec<MarketCalendarEvent>, FetchError> {
        let cookie = self.cookie().await?;
        tokio::time::sleep(self.spacing).await;
        let crumb = successful_body(self.http.get(format!("{}/v1/test/getcrumb", self.query_url)).header(COOKIE, &cookie)).await?;
        if crumb.is_empty() || crumb.contains(|letter: char| letter == '<' || letter.is_whitespace()) {
            return Err(FetchError::Invalid("인증값 모양이 다릅니다".to_owned()));
        }
        tokio::time::sleep(self.spacing).await;
        let symbols = COMPANIES.map(|(symbol, _)| symbol).join(",");
        let request = self.http.get(format!("{}/v7/finance/quote", self.query_url)).query(&[("symbols", &symbols), ("crumb", &crumb)]).header(COOKIE, &cookie);
        parse(&successful_body(request).await?, now)
    }
}

fn event(quote: &Value, now: KstTime) -> Option<MarketCalendarEvent> {
    let (_, korean) = COMPANIES.iter().find(|(symbol, _)| quote["symbol"] == *symbol)?;
    let start = KstTime::from_unix(quote["earningsTimestampStart"].as_i64()?);
    let end = quote["earningsTimestampEnd"].as_i64().map(KstTime::from_unix).filter(|end| end.kst_date() > start.kst_date());
    if end.unwrap_or(start).unix() <= now.unix() {
        return None;
    }
    let last_day = end.map(|end| end.kst_date());
    Some(MarketCalendarEvent {
        day: ContractDate(start.kst_date()),
        timing: last_day.map_or_else(|| at(start), |last| MarketCalendarTiming::Through { last_day: ContractDate(last) }),
        region: MarketCalendarRegion::Us,
        kind: MarketCalendarKind::Earnings,
        importance: MarketCalendarImportance::Normal,
        name: format!("{korean} 실적"),
        expected: quote["isEarningsDateEstimate"].as_bool().unwrap_or(true),
        source: SOURCE.to_owned(),
        market_cap_million_won: quote["marketCap"].as_u64().map(|dollars| dollars.saturating_mul(WON_PER_DOLLAR) / 1_000_000),
    })
}

fn parse(body: &str, now: KstTime) -> Result<Vec<MarketCalendarEvent>, FetchError> {
    let reply: Value = serde_json::from_str(body).map_err(|_| FetchError::Invalid("JSON이 아닙니다".to_owned()))?;
    let quotes = reply["quoteResponse"]["result"].as_array().ok_or_else(|| FetchError::Invalid("결과가 없습니다".to_owned()))?;
    let events: Vec<MarketCalendarEvent> = quotes.iter().filter_map(|quote| event(quote, now)).collect();
    if events.is_empty() { Err(FetchError::Invalid("앞으로의 발표일이 없습니다".to_owned())) } else { Ok(events) }
}
