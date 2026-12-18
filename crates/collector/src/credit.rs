use std::fmt;
use std::path::Path;
use std::time::Duration;

use browser_contract::{self as api, Market};
use domain::KstDate;
use futures::future::BoxFuture;
use serde::Deserialize;
use serde::de::IgnoredAny;
use server::config::Secret;
use shared_data::credit_days::{CreditDayRecord, ledger_path, merge_days, read_records};

use crate::calendar::TransportError;

pub const CREDIT_BASE_URL: &str = "https://apis.data.go.kr/1160100/service/GetKofiaStatisticsInfoService";
const CREDIT_BALANCE_PATH: &str = "getGrantingOfCreditBalanceInfo";
pub const ROWS_PER_PAGE: usize = 1_000;
const MAX_PAGES: usize = 3;
const REFETCHED_DAYS: i64 = 10;
const FIRST_FETCH_DAYS: i64 = 1_900;
const WON_PER_EOK: f64 = 100_000_000.0;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

fn first_published_day() -> KstDate {
    KstDate::new(2021, 11, 1).expect("유효한 날짜다")
}

#[derive(Debug, Clone, Copy)]
pub struct CreditRequest<'a> {
    pub begin: KstDate,
    pub end: KstDate,
    pub page: usize,
    pub service_key: &'a Secret<String>,
}

pub trait CreditTransport: Send + Sync {
    fn fetch<'a>(&'a self, request: CreditRequest<'a>) -> BoxFuture<'a, Result<String, TransportError>>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CreditError {
    Transport(TransportError),
    BadResponse(String),
    Ledger(std::io::ErrorKind),
}

impl fmt::Display for CreditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CreditError::Transport(TransportError::Unreachable) => f.write_str("신용공여 잔고 서비스에 닿지 못했다"),
            CreditError::Transport(TransportError::TimedOut) => f.write_str("신용공여 잔고 서비스가 제때 답하지 않았다"),
            CreditError::Transport(TransportError::HttpStatus(status)) => write!(f, "신용공여 잔고 서비스가 HTTP {status}로 답했다"),
            CreditError::BadResponse(reason) => write!(f, "신용공여 잔고 응답을 읽지 못했다: {reason}"),
            CreditError::Ledger(kind) => write!(f, "신용융자 원장을 읽거나 쓰지 못했다({kind})"),
        }
    }
}

impl std::error::Error for CreditError {}

#[derive(Deserialize)]
struct Envelope {
    response: Response,
}

#[derive(Deserialize)]
struct Response {
    header: Header,
    body: Option<Body>,
}

#[derive(Deserialize)]
struct Header {
    #[serde(rename = "resultCode")]
    result_code: String,
}

#[derive(Deserialize)]
struct Body {
    #[serde(rename = "totalCount")]
    total_count: usize,
    #[serde(default)]
    items: Items,
}

#[derive(Deserialize, Default)]
#[serde(untagged)]
enum Items {
    Listed { item: OneOrMany },
    #[default]
    Missing,
    Blank(IgnoredAny),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum OneOrMany {
    Many(Vec<Item>),
    One(Item),
}

#[derive(Deserialize)]
struct Item {
    #[serde(rename = "basDt")]
    day: String,
    #[serde(rename = "crdTrFingScrs", default)]
    kospi_won: Option<String>,
    #[serde(rename = "crdTrFingKosdaq", default)]
    kosdaq_won: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CreditPage {
    pub total: usize,
    pub items: usize,
    pub records: Vec<CreditDayRecord>,
}

fn balance_eok(won: Option<&str>) -> Option<i64> {
    let won: i64 = won?.trim().parse().ok()?;
    (won > 0).then(|| (won as f64 / WON_PER_EOK).round() as i64)
}

pub fn parse_credit_page(text: &str) -> Result<CreditPage, CreditError> {
    let envelope: Envelope = serde_json::from_str(text).map_err(|error| CreditError::BadResponse(format!("모양이 다르다({:?})", error.classify())))?;
    let Response { header, body } = envelope.response;
    if header.result_code != "00" {
        return Err(CreditError::BadResponse(format!("결과 코드 {}", header.result_code)));
    }
    let Some(body) = body else {
        return Err(CreditError::BadResponse("본문이 없다".to_owned()));
    };
    let items = match body.items {
        Items::Listed { item: OneOrMany::Many(items) } => items,
        Items::Listed { item: OneOrMany::One(item) } => vec![item],
        Items::Missing | Items::Blank(_) if body.total_count == 0 => Vec::new(),
        Items::Missing | Items::Blank(_) => return Err(CreditError::BadResponse(format!("항목 {}건의 모양이 다르다", body.total_count))),
    };
    let mut records = Vec::new();
    for item in &items {
        let day = KstDate::parse_yyyymmdd(&item.day).ok_or_else(|| CreditError::BadResponse(format!("기준일 {}", item.day)))?;
        for (market, won) in [(Market::Kospi, &item.kospi_won), (Market::Kosdaq, &item.kosdaq_won)] {
            if let Some(balance_eok) = balance_eok(won.as_deref()) {
                records.push(CreditDayRecord { day: api::KstDate(day), market, balance_eok });
            }
        }
    }
    Ok(CreditPage { total: body.total_count, items: items.len(), records })
}

pub async fn refresh_credit(transport: &dyn CreditTransport, service_key: &Secret<String>, shared_dir: &Path, today: KstDate) -> Result<usize, CreditError> {
    let path = ledger_path(shared_dir);
    let known = read_records(&path).map_err(|error| CreditError::Ledger(error.kind()))?.map(|(rows, _)| rows).unwrap_or_default();
    let begin = known.iter().map(|record| record.day.0).max().map_or_else(|| first_published_day().max(today.add_days(-FIRST_FETCH_DAYS)), |latest| latest.add_days(-REFETCHED_DAYS));
    let mut records = Vec::new();
    for page in 1..=MAX_PAGES {
        let text = transport.fetch(CreditRequest { begin, end: today, page, service_key }).await.map_err(CreditError::Transport)?;
        let parsed = parse_credit_page(&text)?;
        records.extend(parsed.records);
        if parsed.items == 0 || page * ROWS_PER_PAGE >= parsed.total {
            break;
        }
    }
    merge_days(&path, records).map_err(|error| CreditError::Ledger(error.kind()))
}

#[derive(Debug, Clone)]
pub struct ReqwestCreditTransport {
    client: reqwest::Client,
    url: String,
}

impl ReqwestCreditTransport {
    pub fn new() -> Result<ReqwestCreditTransport, reqwest::Error> {
        ReqwestCreditTransport::with_base_url(CREDIT_BASE_URL)
    }

    pub fn with_base_url(base_url: &str) -> Result<ReqwestCreditTransport, reqwest::Error> {
        let client = reqwest::Client::builder()
            .tls_backend_rustls()
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(reqwest::Error::without_url)?;
        Ok(ReqwestCreditTransport { client, url: format!("{}/{CREDIT_BALANCE_PATH}", base_url.trim_end_matches('/')) })
    }

    async fn get(&self, request: CreditRequest<'_>) -> Result<String, reqwest::Error> {
        let (begin, end, page, rows) = (request.begin.yyyymmdd(), request.end.yyyymmdd(), request.page.to_string(), ROWS_PER_PAGE.to_string());
        let response = self
            .client
            .get(&self.url)
            .query(&[
                ("resultType", "json"),
                ("numOfRows", rows.as_str()),
                ("pageNo", page.as_str()),
                ("beginBasDt", begin.as_str()),
                ("endBasDt", end.as_str()),
                ("serviceKey", request.service_key.expose().as_str()),
            ])
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        let response = response.error_for_status().map_err(reqwest::Error::without_url)?;
        response.text().await.map_err(reqwest::Error::without_url)
    }
}

fn classify(error: &reqwest::Error) -> TransportError {
    if error.is_timeout() {
        TransportError::TimedOut
    } else if let Some(status) = error.status() {
        TransportError::HttpStatus(status.as_u16())
    } else {
        TransportError::Unreachable
    }
}

impl CreditTransport for ReqwestCreditTransport {
    fn fetch<'a>(&'a self, request: CreditRequest<'a>) -> BoxFuture<'a, Result<String, TransportError>> {
        Box::pin(async move {
            self.get(request).await.map_err(|error| {
                tracing::warn!(page = request.page, %error, "신용공여 잔고 요청이 실패했다");
                classify(&error)
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    fn day(text: &str) -> KstDate {
        KstDate::parse_yyyymmdd(text).unwrap()
    }

    fn item(day: &str, kospi_won: &str, kosdaq_won: &str) -> String {
        format!(r#"{{"basDt":"{day}","crdTrFingWhl":"0","crdTrFingScrs":"{kospi_won}","crdTrFingKosdaq":"{kosdaq_won}"}}"#)
    }

    fn page(total: usize, items: &[String]) -> String {
        format!(r#"{{"response":{{"header":{{"resultCode":"00","resultMsg":"NORMAL SERVICE."}},"body":{{"numOfRows":1000,"pageNo":1,"totalCount":{total},"items":{{"item":[{}]}}}}}}}}"#, items.join(","))
    }

    struct Pages {
        pages: Vec<String>,
        asked: Mutex<Vec<(String, String, usize)>>,
    }

    impl CreditTransport for Pages {
        fn fetch<'a>(&'a self, request: CreditRequest<'a>) -> BoxFuture<'a, Result<String, TransportError>> {
            self.asked.lock().unwrap().push((request.begin.yyyymmdd(), request.end.yyyymmdd(), request.page));
            let answer = self.pages.get(request.page - 1).cloned().ok_or(TransportError::HttpStatus(500));
            Box::pin(async move { answer })
        }
    }

    #[test]
    fn a_page_turns_won_into_eok_for_each_market_and_skips_blank_values() {
        let parsed = parse_credit_page(&page(2, &[item("20261215", "19286252672661", "6108126873102"), item("20261214", "19150567748911", "")])).unwrap();
        assert_eq!((parsed.total, parsed.items), (2, 2));
        let rows: Vec<(String, Market, i64)> = parsed.records.iter().map(|r| (r.day.0.yyyymmdd(), r.market, r.balance_eok)).collect();
        assert_eq!(rows, vec![("20261215".to_owned(), Market::Kospi, 192_863), ("20261215".to_owned(), Market::Kosdaq, 61_081), ("20261214".to_owned(), Market::Kospi, 191_506)]);
    }

    #[test]
    fn a_single_item_an_empty_page_and_a_failed_result_code_are_read_as_the_service_sends_them() {
        let single = r#"{"response":{"header":{"resultCode":"00"},"body":{"totalCount":1,"items":{"item":{"basDt":"20211109","crdTrFingScrs":"12930254692401","crdTrFingKosdaq":"10915456121209"}}}}}"#;
        assert_eq!(parse_credit_page(single).unwrap().records.len(), 2);
        let empty = r#"{"response":{"header":{"resultCode":"00"},"body":{"totalCount":0,"items":""}}}"#;
        assert_eq!(parse_credit_page(empty).unwrap(), CreditPage { total: 0, items: 0, records: Vec::new() });
        let failed = r#"{"response":{"header":{"resultCode":"30","resultMsg":"SERVICE_KEY_IS_NOT_REGISTERED_ERROR"}}}"#;
        assert_eq!(parse_credit_page(failed), Err(CreditError::BadResponse("결과 코드 30".to_owned())));
        assert!(matches!(parse_credit_page("<OpenAPI_ServiceResponse/>"), Err(CreditError::BadResponse(_))));
        let reshaped = r#"{"response":{"header":{"resultCode":"00"},"body":{"totalCount":2,"items":{"row":[]}}}}"#;
        assert_eq!(parse_credit_page(reshaped), Err(CreditError::BadResponse("항목 2건의 모양이 다르다".to_owned())));
    }

    #[tokio::test]
    async fn the_first_refresh_reads_every_page_and_the_next_one_starts_shortly_before_the_newest_day() {
        let tmp = tempfile::tempdir().unwrap();
        let key = Secret::new("key".to_owned());
        let first: Vec<String> = (0..ROWS_PER_PAGE).map(|offset| item(&day("20220101").add_days(offset as i64).yyyymmdd(), "100000000", "200000000")).collect();
        let second = vec![item("20261215", "19286252672661", "6108126873102")];
        let pages = Pages { pages: vec![page(ROWS_PER_PAGE + 1, &first), page(ROWS_PER_PAGE + 1, &second)], asked: Mutex::new(Vec::new()) };
        assert_eq!(refresh_credit(&pages, &key, tmp.path(), day("20261218")).await.unwrap(), 2 * (ROWS_PER_PAGE + 1));
        assert_eq!(*pages.asked.lock().unwrap(), vec![("20211101".to_owned(), "20261218".to_owned(), 1), ("20211101".to_owned(), "20261218".to_owned(), 2)]);

        let later = tempfile::tempdir().unwrap();
        let bounded = Pages { pages: vec![page(1, &second)], asked: Mutex::new(Vec::new()) };
        refresh_credit(&bounded, &key, later.path(), day("20300101")).await.unwrap();
        assert_eq!(bounded.asked.lock().unwrap()[0].0, day("20300101").add_days(-1_900).yyyymmdd());

        let again = Pages { pages: vec![page(1, &second)], asked: Mutex::new(Vec::new()) };
        assert_eq!(refresh_credit(&again, &key, tmp.path(), day("20261219")).await.unwrap(), 0);
        assert_eq!(*again.asked.lock().unwrap(), vec![("20261205".to_owned(), "20261219".to_owned(), 1)]);
    }

    #[tokio::test]
    async fn a_failed_page_leaves_the_ledger_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let key = Secret::new("key".to_owned());
        let pages = Pages { pages: vec![page(ROWS_PER_PAGE + 1, &[item("20261215", "100000000", "100000000")])], asked: Mutex::new(Vec::new()) };
        assert_eq!(refresh_credit(&pages, &key, tmp.path(), day("20261218")).await, Err(CreditError::Transport(TransportError::HttpStatus(500))));
        assert!(!ledger_path(tmp.path()).exists());
    }
}
