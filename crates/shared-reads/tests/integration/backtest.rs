use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use contract::ticket::AccountId;
use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume, Weekday};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use browser_contract::Market;
use market_time::Clock;
use broker_io::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::store::{DayBar, Write};
use server::shared_reads::{BacktestService, ScreenerStore};
use shared_reads::{AccountDocuments, DocumentFuture, ReadAccount, Reads, ReadsConfig};
use tower::ServiceExt;

const ALICE: AccountId = AccountId::from_bytes([1; 16]);
const BOB: AccountId = AccountId::from_bytes([2; 16]);
const STOCKS: usize = 12;
const DAYS: usize = 300;

const SOURCE: &str = "strategy(\"시험\", capital=100000000)\nfast = param(5, 3, 9, step=2, label=\"빠른 선\")\nloss = param(8, 4, 12, step=4, label=\"손절\")\nbuy(when=cross_up(sma(close, fast), sma(close, 20)), rank=roc(close, 20), max_positions=5)\nsell(when=cross_down(sma(close, fast), sma(close, 20)))\nstop_loss(loss)\n";

fn clock() -> Clock {
    Clock::frozen(KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))
}

fn work_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("shared-reads-backtest").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
    std::iter::successors(Some(from), |d| Some(d.add_days(1))).filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)).take(count).collect()
}

fn walk(seed: u64, days: &[KstDate]) -> Vec<DayBar> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut next = move |below: u64| {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) % below
    };
    let mut close = 500_000 + next(5_000_000);
    days.iter()
        .map(|&day| {
            let open = close;
            close = (close * (9_600 + next(801)) / 10_000).max(10_000);
            let high = open.max(close) * (10_000 + next(150)) / 10_000;
            let low = open.min(close) * (10_000 - next(150)) / 10_000;
            let centi = |v: u64| Price::from_centi(v).unwrap();
            let volume = 1_000 + next(1_000_000);
            DayBar { day, ohlcv: Ohlcv::try_new(centi(open), centi(high), centi(low), centi(close), Volume(volume)).unwrap(), traded: MillionWon(volume * close / 100_000_000 + 1) }
        })
        .collect()
}

fn market_copy(dir: &Path) -> PathBuf {
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), DAYS);
    let operator = ScreenerStore::open(&dir.join("operator.duckdb")).unwrap();
    let codes: Vec<StockCode> = (0..STOCKS).map(|i| StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap()).collect();
    let listing: Vec<ScreenerListing> = codes.iter().map(|&code| ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) }).collect();
    operator.replace_listing(&listing).unwrap();
    let writes: Vec<Write> = codes.iter().enumerate().map(|(i, &code)| Write::Extend { code, bars: walk(i as u64 + 1, &days), reached_origin: true }).collect();
    operator.write(&writes).unwrap();
    operator.extend_calendar(&days).unwrap();
    operator.set_last_day(*days.last().unwrap()).unwrap();
    let copy = dir.join("screener-copy.duckdb");
    operator.export_copy(&copy).unwrap();
    copy
}

struct Harness {
    router: Router,
    _dir: tempfile::TempDir,
}

impl Harness {
    fn start() -> Harness {
        Harness::with_service(Arc::new(BacktestService::default().with_clock(clock())))
    }

    fn with_service(service: Arc<BacktestService>) -> Harness {
        Harness::with_documents(service, None)
    }

    fn with_documents(service: Arc<BacktestService>, documents: Option<Arc<dyn AccountDocuments>>) -> Harness {
        let dir = work_dir();
        let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: Some(market_copy(dir.path())), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
        let reads = Reads::with_backtest(&config, clock(), None, service).unwrap();
        Harness { router: reads.router(documents), _dir: dir }
    }

    fn app(&self, account: AccountId) -> Router {
        self.router.clone().layer(axum::Extension(ReadAccount(account)))
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        self.post_as(ALICE, path, body).await
    }

    async fn post_as(&self, account: AccountId, path: &str, body: Value) -> (u16, Value) {
        let (status, bytes) = answer(&self.app(account), post_request(path, body)).await;
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

fn post_request(path: &str, body: Value) -> Request<Body> {
    Request::post(path).header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()
}

async fn answer(app: &Router, request: Request<Body>) -> (u16, axum::body::Bytes) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status().as_u16();
    (status, to_bytes(response.into_body(), 8 << 20).await.unwrap())
}

#[tokio::test]
async fn the_run_verdict_candidates_and_trace_routes_compute_from_the_copied_edition() {
    let h = Harness::start();
    let body = json!({"source": format!("{SOURCE}holdout(30)\n"), "params": []});
    let (status, run) = h.post("/api/backtest/run", body.clone()).await;
    assert_eq!((status, run["kind"].as_str()), (200, Some("done")), "{run}");
    assert_eq!(run["cached"], json!(false));
    let (_, again) = h.post("/api/backtest/run", body.clone()).await;
    assert_eq!(again["cached"], json!(true), "같은 계정의 같은 코드는 캐시에서 돌려준다");
    let (status, verdict) = h.post("/api/backtest/verdict", body.clone()).await;
    assert_eq!(status, 200, "{verdict}");
    assert_eq!(verdict["neighbors"].as_array().map(Vec::len), Some(8));
    let (status, candidates) = h.post("/api/backtest/candidates", body).await;
    assert_eq!(status, 200, "{candidates}");
    let (status, timing) = h.post("/api/backtest/timing", json!({"source": format!("{SOURCE}time_stop(5)\n"), "params": []})).await;
    assert_eq!((status, timing["cells"].as_array().map(Vec::len)), (200, Some(5)), "{timing}");
    let (status, trace) = h.post("/api/backtest/trace", json!({"source": SOURCE, "params": [], "code": "300000"})).await;
    assert_eq!(status, 200, "{trace}");
    let (status, invalid) = h.post("/api/backtest/run", json!({"source": "buy(when=", "params": []})).await;
    assert_eq!((status, invalid["kind"].as_str()), (200, Some("invalid")), "{invalid}");
}

#[tokio::test]
async fn from_screen_converts_a_screen_and_vi_reads_the_collector_without_a_screener_edition() {
    let h = Harness::start();
    let screen = json!({"id": "S1", "name": "시험", "markets": [], "exclude": [], "conditions": [{"kind": "new_high", "period": "D", "field": "high", "n": 5, "recentBars": 1}]});
    let (status, converted) = h.post("/api/backtest/from-screen", screen).await;
    assert_eq!(status, 200, "{converted}");
    assert_eq!(converted["kind"], "converted", "{converted}");
    assert!(converted["source"].as_str().is_some_and(|source| source.contains("buy(")), "{converted}");
    assert_eq!((converted["leftOut"].as_array().map(Vec::len), converted["fingerprint"].as_str().map(str::len)), (Some(0), Some(64)), "{converted}");
    let (status, code) = h.post("/api/screener/condition-code", json!({"kind": "new_high", "period": "W", "field": "high", "n": 5, "recentBars": 2})).await;
    assert_eq!((status, code["output"]["name"].as_str()), (200, Some("신고가")), "{code}");
    assert!(code["source"].as_str().is_some_and(|source| source.contains("param(5,")), "{code}");
    let (status, refused) = h.post("/api/screener/condition-code", json!({"kind": "rank", "by": "gain", "within": 10})).await;
    assert_eq!(status, 400, "{refused}");
    let (status, bytes) = answer(&h.app(ALICE), Request::get("/api/backtest/vi?code=005930&from=2026-11-02&to=2026-11-09").body(Body::empty()).unwrap()).await;
    let vi: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!((status, vi["code"].as_str()), (200, Some("005930")), "{vi}");
    let (status, _) = answer(&h.app(ALICE), Request::get("/api/backtest/vi?code=005930&from=2026-11-09&to=2026-11-02").body(Body::empty()).unwrap()).await;
    assert_eq!(status, 400);
}

struct AliceIndicator;

impl AccountDocuments for AliceIndicator {
    fn heatmap_themes(&self, _: AccountId) -> DocumentFuture<'_> {
        Box::pin(async move { Ok(None) })
    }

    fn recommended_themes(&self) -> DocumentFuture<'_> {
        Box::pin(async move { Ok(None) })
    }

    fn custom_indicator<'a>(&'a self, account: AccountId, id: &'a str) -> DocumentFuture<'a> {
        let body = (account == ALICE && id == "mine").then(|| json!({"source": "up = close > open\n"}));
        Box::pin(async move { Ok(body) })
    }
}

#[tokio::test]
async fn from_screen_moves_only_the_signed_in_accounts_own_indicator_into_the_code() {
    let h = Harness::with_documents(Arc::new(BacktestService::default().with_clock(clock())), Some(Arc::new(AliceIndicator)));
    let screen = json!({"id": "S1", "name": "내 지표", "markets": [], "exclude": [], "conditions": [{"kind": "custom_indicator", "period": "D", "recentBars": 1, "indicatorId": "mine", "output": {"from": "variable", "name": "up"}, "test": {"kind": "holds"}}]});
    let (status, own) = h.post("/api/backtest/from-screen", screen.clone()).await;
    assert_eq!((status, own["kind"].as_str()), (200, Some("converted")), "{own}");
    assert!(own["source"].as_str().is_some_and(|source| source.contains("c1_up = close > open")), "{own}");
    let (status, other) = h.post_as(BOB, "/api/backtest/from-screen", screen).await;
    assert_eq!((status, other["kind"].as_str(), &other["leftOut"]), (200, Some("nothing"), &json!([{"condition": 1, "reason": "내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요"}])), "{other}");
}

#[tokio::test]
async fn without_a_screener_copy_the_compute_routes_do_not_exist() {
    let dir = work_dir();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let app = Reads::new(&config, clock()).unwrap().router(None).layer(axum::Extension(ReadAccount(ALICE)));
    for path in ["/api/backtest/run", "/api/backtest/verdict", "/api/backtest/candidates", "/api/backtest/timing", "/api/backtest/trace", "/api/backtest/sweep", "/api/backtest/from-screen", "/api/screener/condition-code"] {
        assert_eq!(answer(&app, post_request(path, json!({}))).await.0, 404, "{path}");
    }
}

#[tokio::test]
async fn a_saturated_wait_queue_answers_503_with_a_retry_time_and_recovers_when_a_slot_frees() {
    let service = Arc::new(BacktestService::new(1, server::backtest_run::TIME_LIMIT).with_queue_limit(1).with_clock(clock()));
    let h = Harness::with_service(service.clone());
    let slot = service.occupy().await;
    let queued = tokio::spawn({
        let app = h.app(ALICE);
        async move { answer(&app, post_request("/api/backtest/run", json!({"source": SOURCE, "params": []}))).await }
    });
    while service.waiting_count() == 0 {
        tokio::task::yield_now().await;
    }
    let other = format!("{SOURCE}costs(commission=0.03, slippage=0.2)\n");
    let (status, refused) = h.post_as(BOB, "/api/backtest/verdict", json!({"source": other, "params": []})).await;
    assert_eq!(status, 503, "{refused}");
    assert_eq!(refused["error"]["reason"], json!("rate_limited"));
    assert_eq!(refused["error"]["retryAt"], json!(clock().now().plus_secs(server::backtest_run::BUSY_RETRY_SECS).unix()));
    drop(slot);
    let (status, bytes) = queued.await.unwrap();
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&bytes));
    assert_eq!(service.waiting_count(), 0);
    assert_eq!(h.post_as(BOB, "/api/backtest/run", json!({"source": other, "params": []})).await.0, 200, "자리가 나면 다시 받는다");
}

async fn next_line(body: &mut Body, pending: &mut Vec<u8>) -> Option<Value> {
    loop {
        if let Some(at) = pending.iter().position(|&byte| byte == b'\n') {
            let line: Vec<u8> = pending.drain(..=at).collect();
            return Some(serde_json::from_slice(&line).unwrap());
        }
        let frame = body.frame().await?.unwrap();
        if let Ok(data) = frame.into_data() {
            pending.extend_from_slice(&data);
        }
    }
}

#[tokio::test]
async fn a_sweep_streams_ndjson_lines_before_it_finishes_and_a_newer_sweep_of_the_same_account_cancels_it() {
    let service = Arc::new(BacktestService::new(1, server::backtest_run::TIME_LIMIT).with_clock(clock()));
    let h = Harness::with_service(service.clone());
    let slot = service.occupy().await;
    let request = || post_request("/api/backtest/sweep", json!({"source": SOURCE, "x": 0, "y": 1}));
    let first = h.app(ALICE).oneshot(request()).await.unwrap();
    assert_eq!(first.headers().get("content-type").and_then(|v| v.to_str().ok()), Some("application/x-ndjson"));
    let mut first_body = first.into_body();
    let mut first_lines = Vec::new();
    let started = next_line(&mut first_body, &mut first_lines).await.expect("실행 자리가 막혀 있어도 첫 줄은 먼저 온다");
    assert_eq!((started["kind"].as_str(), started["cells"].as_u64()), (Some("started"), Some(12)), "{started}");
    let second = h.app(ALICE).oneshot(request()).await.unwrap();
    let mut second_body = second.into_body();
    let mut second_lines = Vec::new();
    assert_eq!(next_line(&mut second_body, &mut second_lines).await.unwrap()["kind"], json!("started"));
    drop(slot);
    let stopped = next_line(&mut first_body, &mut first_lines).await.expect("취소된 스윕은 멈춤 줄로 끝난다");
    assert_eq!(stopped["kind"], json!("stopped"), "{stopped}");
    assert!(stopped["reason"].as_str().is_some_and(|reason| reason.contains("취소")), "{stopped}");
    let mut cells = 0;
    let done = loop {
        let line = next_line(&mut second_body, &mut second_lines).await.expect("새 스윕은 끝까지 흐른다");
        match line["kind"].as_str() {
            Some("cell") => cells += 1,
            Some("done") => break line,
            other => panic!("뜻밖의 줄 {other:?}: {line}"),
        }
    };
    assert_eq!((cells, done["cells"].as_u64()), (12, Some(12)));
}

#[tokio::test]
async fn dropping_the_stream_cancels_the_sweep_and_another_account_is_not_cancelled() {
    let service = Arc::new(BacktestService::new(1, server::backtest_run::TIME_LIMIT).with_clock(clock()));
    let h = Harness::with_service(service.clone());
    let slot = service.occupy().await;
    let request = || post_request("/api/backtest/sweep", json!({"source": SOURCE, "x": 0}));
    let mut dropped = h.app(ALICE).oneshot(request()).await.unwrap().into_body();
    let mut lines = Vec::new();
    assert_eq!(next_line(&mut dropped, &mut lines).await.unwrap()["kind"], json!("started"));
    let mut bob = h.app(BOB).oneshot(request()).await.unwrap().into_body();
    let mut bob_lines = Vec::new();
    assert_eq!(next_line(&mut bob, &mut bob_lines).await.unwrap()["kind"], json!("started"));
    drop(dropped);
    drop(slot);
    let mut finished = None;
    while let Some(line) = next_line(&mut bob, &mut bob_lines).await {
        if line["kind"] == json!("done") || line["kind"] == json!("stopped") {
            finished = Some(line);
            break;
        }
    }
    assert_eq!(finished.expect("다른 계정의 스윕은 끝난다")["kind"], json!("done"));
}
