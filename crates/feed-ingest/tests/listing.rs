use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, KstTime, Market, StockCode, Symbol, SymbolInfo, SymbolKind};
use feed_ingest::expected::NxtListing;
use feed_ingest::listing::{DirectorySource, RETRY_DELAYS, spawn_refresh};
use feed_ingest::live::KiwoomFactory;
use feed_ingest::KeyName;
use server::clock::{Clock, kst};
use server::config::Secret;
use server::kiwoom::api::Endpoint;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market_source::{Priority, SourceError};
use server::symbols::Directory;
use tokio::time::{advance, sleep};

fn code(text: &str) -> StockCode {
    StockCode::parse(text).unwrap()
}

fn directory(items: &[(&str, bool)]) -> Directory {
    Directory::build(
        items
            .iter()
            .map(|(text, nxt_enabled)| SymbolInfo {
                symbol: Symbol::Stock(code(text)),
                name: (*text).to_owned(),
                kind: SymbolKind::Common,
                market: Market::Kospi,
                nxt_enabled: *nxt_enabled,
            })
            .collect(),
    )
}

#[derive(Clone)]
struct ScriptedDirectory {
    calls: Arc<Mutex<Vec<(Priority, KstTime)>>>,
    responses: Arc<Mutex<VecDeque<Result<Directory, SourceError>>>>,
    clock: Clock,
}

impl ScriptedDirectory {
    fn new(clock: Clock, responses: impl IntoIterator<Item = Result<Directory, SourceError>>) -> ScriptedDirectory {
        ScriptedDirectory {
            calls: Arc::new(Mutex::new(Vec::new())),
            responses: Arc::new(Mutex::new(responses.into_iter().collect())),
            clock,
        }
    }

    fn calls(&self) -> Vec<(Priority, KstTime)> {
        self.calls.lock().unwrap().clone()
    }
}

impl DirectorySource for ScriptedDirectory {
    async fn directory(&self, priority: Priority) -> Result<Directory, SourceError> {
        self.calls.lock().unwrap().push((priority, self.clock.now()));
        self.responses.lock().unwrap().pop_front().unwrap_or_else(|| Err(SourceError::Malformed("exhausted".into())))
    }
}

async fn settle() {
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn preloads_only_nxt_stocks_on_start_and_refreshes_after_daily_reset() {
    let day1 = KstDate::new(2026, 11, 30).unwrap();
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let clock = Clock::fake(kst(day1, 7, 44, 0));
    let source = ScriptedDirectory::new(
        clock.clone(),
        [
            Ok(directory(&[("005930", true), ("000660", false)])),
            Ok(directory(&[("005930", false), ("035420", true)])),
            Ok(directory(&[("000660", true)])),
        ],
    );
    let listing = NxtListing::default();
    let task = spawn_refresh(source.clone(), clock.clone(), listing.clone());

    settle().await;
    assert!(listing.contains(code("005930")));
    assert!(!listing.contains(code("000660")));
    assert_eq!(source.calls(), vec![(Priority::Background, kst(day1, 7, 44, 0))]);

    advance(Duration::from_secs(59)).await;
    settle().await;
    assert_eq!(source.calls().len(), 1);

    advance(Duration::from_secs(1)).await;
    settle().await;
    assert!(!listing.contains(code("005930")));
    assert!(listing.contains(code("035420")));
    assert_eq!(source.calls().len(), 2);
    assert_eq!(source.calls()[1], (Priority::Background, kst(day1, 7, 45, 0)));

    advance(Duration::from_secs(24 * 60 * 60)).await;
    settle().await;
    assert!(!listing.contains(code("035420")));
    assert!(listing.contains(code("000660")));
    assert_eq!(source.calls().len(), 3);
    assert_eq!(source.calls()[2], (Priority::Background, kst(day2, 7, 45, 0)));

    task.abort();
}

#[tokio::test(start_paused = true)]
async fn failures_keep_the_previous_listing_and_back_off_one_five_fifteen_minutes() {
    let day = KstDate::new(2026, 11, 30).unwrap();
    let clock = Clock::fake(kst(day, 8, 0, 0));
    let err = || Err(SourceError::Malformed("temporary".into()));
    let source = ScriptedDirectory::new(
        clock.clone(),
        [
            err(),
            err(),
            err(),
            err(),
            Ok(directory(&[("005930", true)])),
        ],
    );
    let listing = NxtListing::default();
    listing.replace([code("035420")]);
    let task = spawn_refresh(source.clone(), clock.clone(), listing.clone());

    settle().await;
    assert_eq!(source.calls().len(), 1);
    assert!(listing.contains(code("035420")));

    for (index, wait) in [RETRY_DELAYS[0], RETRY_DELAYS[1], RETRY_DELAYS[2], RETRY_DELAYS[2]].into_iter().enumerate() {
        advance(wait - Duration::from_secs(1)).await;
        settle().await;
        assert_eq!(source.calls().len(), index + 1);
        assert!(listing.contains(code("035420")));

        advance(Duration::from_secs(1)).await;
        settle().await;
        assert_eq!(source.calls().len(), index + 2);
    }

    assert!(!listing.contains(code("035420")));
    assert!(listing.contains(code("005930")));

    task.abort();
}

struct SyntheticKiwoomTransport {
    requests: Arc<Mutex<Vec<Endpoint>>>,
}

impl Transport for SyntheticKiwoomTransport {
    fn send(&self, req: HttpRequest) -> Pin<Box<dyn Future<Output = Result<HttpResponse, TransportError>> + Send + 'static>> {
        self.requests.lock().unwrap().push(req.api_id);
        let body = match req.api_id {
            Endpoint::ISSUE => r#"{"return_code":0,"return_msg":"","token_type":"bearer","token":"synthetic-token","expires_dt":"20261201235959"}"#.to_owned(),
            _ if req.body.expose().contains(r#""mrkt_tp":"0""#) => {
                r#"{"return_code":0,"return_msg":"","list":[{"code":"005930","name":"삼성전자","marketCode":"0","companyClassName":"","nxtEnable":"Y","regDay":"19750611","auditInfo":"정상","listCount":"100"},{"code":"000660","name":"SK하이닉스","marketCode":"0","companyClassName":"","nxtEnable":"N","regDay":"19961226","auditInfo":"정상","listCount":"100"}]}"#.to_owned()
            }
            _ => {
                r#"{"return_code":0,"return_msg":"","list":[{"code":"247540","name":"에코프로비엠","marketCode":"10","companyClassName":"","nxtEnable":"Y","regDay":"20190305","auditInfo":"정상","listCount":"100"}]}"#.to_owned()
            }
        };
        Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body }) })
    }
}

#[tokio::test(start_paused = true)]
async fn kiwoom_factory_populates_nxt_listing_through_rest_directory() {
    let day = KstDate::new(2026, 11, 30).unwrap();
    let clock = Clock::fake(kst(day, 8, 30, 0));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let transport = Arc::new(SyntheticKiwoomTransport { requests: requests.clone() });
    let auth = KiwoomAuth::new(Secret::new("app-key".into()), Secret::new("app-secret".into()), None);
    let rest = KiwoomRest::new(transport, auth, clock.clone());
    let listing = NxtListing::default();
    let mut rests = HashMap::new();
    rests.insert(KeyName("live-1".into()), rest);

    let _factory = KiwoomFactory::new("wss://synthetic.local".into(), clock, rests, listing.clone());

    for _ in 0..20 {
        sleep(Duration::from_millis(100)).await;
        if listing.contains(code("005930")) && listing.contains(code("247540")) {
            break;
        }
    }

    assert!(listing.contains(code("005930")));
    assert!(listing.contains(code("247540")));
    assert!(!listing.contains(code("000660")));
    assert!(requests.lock().unwrap().len() >= 3);
}
