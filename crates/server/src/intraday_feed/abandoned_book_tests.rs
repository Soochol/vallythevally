use std::sync::Arc;
use std::time::Duration;

use domain::{KstDate, Market, StockCode, Symbol, SymbolInfo, SymbolKind};

use crate::app::{ApplicationInputs, application};
use crate::clock::{Clock, kst};
use crate::config::Secret;
use crate::db::AppDb;
use crate::kiwoom::api::ApiId;
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::rest::testing::{FakeTransport, ok};
use crate::kiwoom::rest::{Access, KiwoomRest, QueueDepth};
use crate::kiwoom::stream::KiwoomStream;
use crate::kiwoom::wire::TokenResponse;
use crate::symbols::{Directory, SymbolDirectory};

const WAIT_LIMIT: Duration = Duration::from_secs(10);
const KRX_BOOK: &str = "/api/symbols/005930/order-book?venue=krx";
const COMBINED_BOOK: &str = "/api/symbols/005930/order-book?venue=combined";

struct Running {
    rest: KiwoomRest,
    kiwoom: Arc<FakeTransport>,
    client: reqwest::Client,
    base: String,
    serving: tokio::task::JoinHandle<()>,
    _events: tokio::sync::mpsc::Sender<crate::market_source::stream::StreamEvent>,
    _dir: tempfile::TempDir,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.serving.abort();
    }
}

async fn start() -> Running {
    let dir = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FakeTransport::new(Duration::ZERO, |sent| {
        assert_eq!(sent.api_id, ApiId::Ka10004, "호가 말고는 키움을 부르지 않는다");
        let mut body: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/kiwoom/ka10004_005930_AL.json")).unwrap();
        body["return_code"] = 0.into();
        body["return_msg"] = "정상".into();
        ok(body, None)
    }));
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
    let rest = KiwoomRest::new(Arc::new(kiwoom.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
    rest.auth().record_issued(TokenResponse { token: "tok".into(), expires_dt: "20991231000000".into() }, clock.now()).unwrap();
    let symbols = Arc::new(SymbolDirectory::default());
    symbols.replace(Directory::build(vec![SymbolInfo { symbol: Symbol::Stock(StockCode::parse("005930").unwrap()), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true }]));
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let screener_store = crate::screener::store::Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let (stream, _desired) = KiwoomStream::detached();
    let (events, receiver) = tokio::sync::mpsc::channel(8);
    let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols, db, screener_store, stream: (stream, receiver), static_dir: dir.path().to_owned(), screener_update_on_connect: false });
    rest.set_access(Access::Open);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let router = crate::http::router(state);
    let serving = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let client = reqwest::Client::builder().no_proxy().timeout(WAIT_LIMIT).build().unwrap();
    Running { rest, kiwoom, client, base, serving, _events: events, _dir: dir }
}

impl Running {
    fn ask(&self, path: &'static str) -> tokio::task::JoinHandle<u16> {
        let client = self.client.clone();
        let url = format!("{}{path}", self.base);
        tokio::spawn(async move { client.get(url).send().await.unwrap().status().as_u16() })
    }

    fn books_asked(&self) -> Vec<String> {
        self.kiwoom.sent().iter().map(|sent| serde_json::from_str::<serde_json::Value>(&sent.body).unwrap()["stk_cd"].as_str().unwrap().to_owned()).collect()
    }

    async fn wait_for_queue(&self, queued: usize, abandoned: usize) {
        let expected = QueueDepth { queued, abandoned };
        tokio::time::timeout(WAIT_LIMIT, async {
            while self.rest.queue_depth(ApiId::Ka10004) != expected {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("호가 대기열이 {expected:?}가 되지 않았다: {:?}", self.rest.queue_depth(ApiId::Ka10004)));
    }
}

#[tokio::test]
async fn a_request_the_client_dropped_while_it_waited_in_the_queue_is_never_sent() {
    let running = start().await;
    let held = running.rest.hold_queue();
    let first = running.ask(KRX_BOOK);
    running.wait_for_queue(1, 0).await;
    let dropped = running.ask(COMBINED_BOOK);
    running.wait_for_queue(2, 0).await;
    assert!(running.books_asked().is_empty(), "대기열이 멈춰 있어 첫 요청도 아직 나가지 않았다");
    dropped.abort();
    let _ = dropped.await;
    running.wait_for_queue(2, 1).await;
    drop(held);
    assert_eq!(first.await.unwrap(), 200);
    assert_eq!(running.books_asked(), ["005930"], "끊긴 요청은 대기열이 풀려도 나가지 않는다");
}

#[tokio::test]
async fn requests_the_client_kept_are_sent_in_arrival_order_once_the_queue_resumes() {
    let running = start().await;
    let held = running.rest.hold_queue();
    let first = running.ask(KRX_BOOK);
    running.wait_for_queue(1, 0).await;
    let second = running.ask(COMBINED_BOOK);
    running.wait_for_queue(2, 0).await;
    assert!(running.books_asked().is_empty(), "대기열이 멈춰 있어 요청이 아직 나가지 않았다");
    drop(held);
    assert_eq!((first.await.unwrap(), second.await.unwrap()), (200, 200));
    assert_eq!(running.books_asked(), ["005930", "005930_AL"]);
}
