use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use collector::protocol::KeyName;
use collector::shared::{JobLoop, JobName, LoopStats, Market, Slice};
use domain::{KstDate, Symbol};
use futures::future::BoxFuture;
use serde_json::{Value, json};
use market_time::{Clock, kst};
use server::config::Secret;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::shared_data::{Board, DataKind, SymbolsBody};
use tokio::time::sleep;

fn today() -> KstDate {
    KstDate::new(2026, 11, 23).unwrap()
}

#[derive(Default)]
struct Kiwoom {
    lists: AtomicUsize,
    fails: AtomicBool,
    endless: AtomicBool,
}

fn respond(body: Value) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
    let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
    Box::pin(async move { Ok(response) })
}

fn row(code: &str, name: &str, market: &str) -> Value {
    json!({"code": code, "name": name, "marketCode": market, "companyClassName": "", "nxtEnable": "Y", "regDay": "19750611", "auditInfo": "정상", "listCount": "0000000000001000"})
}

#[derive(Clone)]
struct Wire(Arc<Kiwoom>);

impl Transport for Wire {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        match request.api_id.as_str() {
            "au10001" => respond(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})),
            "ka10099" => {
                self.0.lists.fetch_add(1, Ordering::SeqCst);
                if self.0.fails.load(Ordering::SeqCst) {
                    return Box::pin(async { Err(TransportError::refused()) });
                }
                let market = serde_json::from_str::<Value>(request.body.expose()).unwrap()["mrkt_tp"].as_str().unwrap().to_owned();
                let list = match market.as_str() {
                    "10" => vec![row("035720", "카카오", "10")],
                    _ => vec![row("005930", "삼성전자", "0"), row("069500", "KODEX 200", "8")],
                };
                if self.0.endless.load(Ordering::SeqCst) {
                    let page = self.0.lists.load(Ordering::SeqCst);
                    let response = HttpResponse { status: 200, next_key: Some(format!("page-{page}")), body: json!({"return_code": 0, "list": list}).to_string() };
                    return Box::pin(async move { Ok(response) });
                }
                respond(json!({"return_code": 0, "list": list}))
            }
            other => panic!("준비하지 않은 요청: {other}"),
        }
    }
}

fn start(kiwoom: &Arc<Kiwoom>, clock: &Clock, shared: &Path) -> tokio::task::JoinHandle<()> {
    let rest = KiwoomRest::new(Arc::new(Wire(kiwoom.clone())), KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None), clock.clone());
    rest.set_access(Access::Open);
    let job_loop = JobLoop { job: JobName::Symbols.job(), observation_date: today(), period: Duration::from_secs(60), slice: Slice::WHOLE, peers: Vec::new(), options: Value::Null };
    let (clock, shared) = (clock.clone(), shared.to_owned());
    tokio::spawn(async move {
        let stats = LoopStats::default();
        job_loop.run(Market::Kiwoom(&rest), &KeyName::parse("rest-01").unwrap(), &shared, &clock, &stats).await;
    })
}

fn stored(shared: &Path) -> Option<Arc<server::shared_data::Loaded<SymbolsBody>>> {
    let board = Board::<SymbolsBody>::new(DataKind::Symbols);
    board.poll(shared);
    board.current()
}

fn work_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("shared-symbols").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

#[tokio::test(start_paused = true)]
async fn the_symbol_dictionary_is_written_once_after_half_past_seven_and_builds_the_directory() {
    let shared = work_dir();
    let kiwoom = Arc::new(Kiwoom::default());
    let clock = Clock::fake(kst(today(), 7, 28, 0));
    let task = start(&kiwoom, &clock, shared.path());
    sleep(Duration::from_secs(100)).await;
    assert_eq!(kiwoom.lists.load(Ordering::SeqCst), 0, "07:30 전에는 부르지 않는다");
    sleep(Duration::from_secs(200)).await;
    assert_eq!(kiwoom.lists.load(Ordering::SeqCst), 2, "거래소와 코스닥 목록을 한 번씩 받는다");
    sleep(Duration::from_secs(600)).await;
    assert_eq!(kiwoom.lists.load(Ordering::SeqCst), 2, "오늘 파일이 있으면 다시 받지 않는다");
    task.abort();
    let loaded = stored(shared.path()).unwrap();
    assert_eq!((loaded.header.observation_date.as_str(), loaded.header.sources[0].key_name.as_str()), ("20261123", "rest-01"));
    let directory = server::symbols::directory_of_body(&loaded.body);
    let name = |code: &str| directory.get(Symbol::parse(code).unwrap()).map(|info| info.name.clone());
    assert_eq!((name("005930"), name("069500"), name("035720")), (Some("삼성전자".into()), Some("KODEX 200".into()), Some("카카오".into())));
}

#[tokio::test(start_paused = true)]
async fn a_failed_list_is_asked_again_five_minutes_later() {
    let shared = work_dir();
    let kiwoom = Arc::new(Kiwoom::default());
    kiwoom.fails.store(true, Ordering::SeqCst);
    let clock = Clock::fake(kst(today(), 7, 30, 0));
    let task = start(&kiwoom, &clock, shared.path());
    sleep(Duration::from_secs(10)).await;
    let first = kiwoom.lists.load(Ordering::SeqCst);
    assert!(first >= 1);
    sleep(Duration::from_secs(250)).await;
    assert_eq!(kiwoom.lists.load(Ordering::SeqCst), first, "5분이 지나기 전에는 다시 묻지 않는다");
    assert!(stored(shared.path()).is_none());
    kiwoom.fails.store(false, Ordering::SeqCst);
    sleep(Duration::from_secs(100)).await;
    assert!(stored(shared.path()).is_some(), "5분 뒤 다시 받아 쓴다");
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn a_list_cut_at_the_page_limit_is_not_written() {
    let shared = work_dir();
    let kiwoom = Arc::new(Kiwoom::default());
    kiwoom.endless.store(true, Ordering::SeqCst);
    let clock = Clock::fake(kst(today(), 7, 30, 0));
    let task = start(&kiwoom, &clock, shared.path());
    sleep(Duration::from_secs(30)).await;
    task.abort();
    assert!(kiwoom.lists.load(Ordering::SeqCst) > 2, "쪽을 이어 받았다");
    assert!(stored(shared.path()).is_none(), "잘린 목록은 쓰지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_list_much_shorter_than_the_previous_days_is_not_written() {
    let shared = work_dir();
    let yesterday = KstDate::new(2026, 11, 22).unwrap();
    let rows: Vec<server::shared_data::ListedRow> = (0..100).map(|n| serde_json::from_value(row(&format!("{:06}", 100_000 + n), "이전", "0")).unwrap()).collect();
    let header = server::shared_data::Header::new(DataKind::Symbols, yesterday, 1, 1, vec![]);
    server::shared_data::write_snapshot_at(server::shared_data::data_path(shared.path(), DataKind::Symbols, &yesterday.yyyymmdd(), "json"), header, SymbolsBody { rows }).unwrap();
    let kiwoom = Arc::new(Kiwoom::default());
    let clock = Clock::fake(kst(today(), 7, 30, 0));
    let task = start(&kiwoom, &clock, shared.path());
    sleep(Duration::from_secs(30)).await;
    task.abort();
    assert_eq!(kiwoom.lists.load(Ordering::SeqCst), 2);
    assert_eq!(stored(shared.path()).unwrap().header.observation_date, "20261122", "크게 줄어든 목록은 오늘 파일로 쓰지 않는다");
}

