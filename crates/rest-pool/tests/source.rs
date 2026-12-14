use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{Feed, KstDate, Period, SeriesKey, StockCode, Venue};
use futures::future::{BoxFuture, join_all};
use rest_pool::{PoolSettings, PooledSource, QUOTE_BATCH_WINDOW};
use serde_json::Value;
use browser_contract::ApiErrorReason;
use broker_io::kiwoom::auth::KiwoomAuth;
use broker_io::kiwoom::rest::KiwoomRest;
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use broker_io::kiwoom::wire::TokenResponse;
use broker_io::market_source::{Cursor, MarketSource, MergeScope, Priority, SourceError};
use support::{clock_on, pool_of, token_of};
use tokio::time::{Instant, sleep};

mod support;

#[derive(Debug, Clone)]
struct Sent {
    api_id: String,
    token: String,
    cont: Option<String>,
    body: String,
    at: Instant,
}

#[derive(Default)]
struct FixtureKiwoom {
    sent: Mutex<Vec<Sent>>,
    blocked: Mutex<HashSet<String>>,
}

fn fixture(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/tests/fixtures/kiwoom").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))).unwrap()
}

fn fixture_name(api_id: &str, body: &str, continued: bool) -> &'static str {
    match (api_id, continued) {
        ("ka10099", _) if body.contains("\"mrkt_tp\":\"10\"") => "ka10099_10",
        ("ka10099", _) => "ka10099_0",
        ("ka10081", _) => "ka10081_005930_AL",
        ("ka10080", false) => "ka10080_196170_AL_60_today_p1",
        ("ka10080", true) => "ka10080_196170_AL_60_today_p2",
        ("ka10001", _) => "ka10001_005930_AL",
        ("ka10004", _) => "ka10004_005930_AL",
        ("ka10095", _) => "ka10095_synthetic",
        ("ka10003", false) => "ka10003_005930_AL_p1",
        ("ka10003", true) => "ka10003_005930_AL_p2",
        ("ka90008", false) => "ka90008_005930_AL_p1",
        ("ka90008", true) => "ka90008_005930_AL_p2",
        _ => panic!("시험에 없는 요청 {api_id}"),
    }
}

fn respond(mut body: Value, continued: bool) -> HttpResponse {
    let object = body.as_object_mut().unwrap();
    let headers = object.remove("_headers").unwrap_or(Value::Null);
    object.retain(|key, _| !key.starts_with('_'));
    object.entry("return_code").or_insert(Value::from(0));
    let next_key = (!continued && headers["cont-yn"] == "Y").then(|| headers["next-key"].as_str().unwrap_or("").to_owned());
    HttpResponse { status: 200, next_key, body: body.to_string() }
}

impl FixtureKiwoom {
    fn block(&self, token: String) {
        self.blocked.lock().unwrap().insert(token);
    }

    fn sent_of(&self, api_id: &str) -> Vec<Sent> {
        self.sent.lock().unwrap().iter().filter(|sent| sent.api_id == api_id).cloned().collect()
    }
}

impl Transport for FixtureKiwoom {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = req.api_id.as_str().to_owned();
        let body = req.body.expose().clone();
        let cont = req.cont.map(|cont| cont.as_str().to_owned());
        let token = req.token.map(|token| token.expose().clone()).unwrap_or_default();
        let response = if self.blocked.lock().unwrap().contains(&token) {
            HttpResponse { status: 200, next_key: None, body: serde_json::json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}).to_string() }
        } else {
            respond(fixture(fixture_name(&api_id, &body, cont.is_some())), cont.is_some())
        };
        self.sent.lock().unwrap().push(Sent { api_id, token, cont, body, at: Instant::now() });
        Box::pin(async move {
            sleep(Duration::from_millis(5)).await;
            Ok(response)
        })
    }
}

fn today() -> KstDate {
    KstDate::new(2026, 11, 6).unwrap()
}

fn single(kiwoom: Arc<FixtureKiwoom>) -> KiwoomRest {
    let clock = clock_on(today());
    let auth = KiwoomAuth::keyless(None);
    auth.record_issued(TokenResponse { token: "FAKE-TOKEN-single".to_owned(), expires_dt: "20991231000000".to_owned() }, clock.now()).unwrap();
    KiwoomRest::new(kiwoom, auth, clock)
}

fn pooled(kiwoom: Arc<FixtureKiwoom>, root: &Path, lanes: usize, with_tokens: bool) -> PooledSource {
    let pool = Arc::new(pool_of(root, lanes, with_tokens, kiwoom, clock_on(today()), PoolSettings::default()));
    pool.refresh_tokens();
    PooledSource::new(pool)
}

fn code(text: &str) -> StockCode {
    StockCode::parse(text).unwrap()
}

fn stock(text: &str, period: Period) -> SeriesKey {
    SeriesKey { feed: Feed::Stock(code(text), Venue::Combined), period }
}

#[tokio::test(start_paused = true)]
async fn the_pool_answers_every_market_source_call_the_same_as_a_single_key_source() {
    let root = tempfile::tempdir().unwrap();
    let alone = single(Arc::new(FixtureKiwoom::default()));
    let pool = pooled(Arc::new(FixtureKiwoom::default()), root.path(), 3, true);
    let sources: [&dyn MarketSource; 2] = [&alone, &pool];
    let p = Priority::Screen;
    let scope = MergeScope::default();

    let [a, b] = sources.map(|source| source.directory(p));
    let (a, b) = (a.await.unwrap(), b.await.unwrap());
    assert!(a.len() > 2);
    assert_eq!(a.len(), b.len());
    assert_eq!(a.screener_listing(), b.screener_listing());

    let [a, b] = sources.map(|source| source.fundamentals(code("005930"), p));
    assert_eq!(a.await.unwrap(), b.await.unwrap());

    let rows = vec![(code("005930"), Venue::Combined), (code("000660"), Venue::Combined), (code("035720"), Venue::Combined)];
    let [a, b] = sources.map(|source| source.quotes(rows.clone(), p));
    let a = a.await.unwrap();
    assert_eq!(a.len(), 3);
    assert_eq!(a, b.await.unwrap());

    let [a, b] = sources.map(|source| source.day_summary(code("005930"), Venue::Combined, p));
    let a = a.await.unwrap();
    assert!(a.price_won.is_some());
    assert_eq!(a, b.await.unwrap());

    let [a, b] = sources.map(|source| source.order_book(code("005930"), Venue::Combined, p));
    assert_eq!(a.await.unwrap(), b.await.unwrap());

    for key in [stock("005930", Period::Day), stock("196170", Period::M60)] {
        let mut cursors: [Option<Cursor>; 2] = [None, None];
        for page in 0..2 {
            let [a, b] = [0, 1].map(|index| sources[index].chart_page(key, today(), cursors[index].clone(), p, scope));
            let (a, b) = (a.await.unwrap(), b.await.unwrap());
            assert!(!a.bars.is_empty(), "{key:?} {page}쪽");
            assert_eq!(a.bars, b.bars, "{key:?} {page}쪽");
            assert_eq!(a.next.is_some(), b.next.is_some(), "{key:?} {page}쪽");
            cursors = [a.next, b.next];
            if cursors[0].is_none() {
                break;
            }
        }
    }

    let mut cursors: [Option<Cursor>; 2] = [None, None];
    for page in 0..2 {
        let [a, b] = [0, 1].map(|index| sources[index].trades_page(code("005930"), Venue::Combined, cursors[index].clone(), p));
        let (a, b) = (a.await.unwrap(), b.await.unwrap());
        assert!(!a.rows.is_empty(), "체결 {page}쪽");
        assert_eq!((&a.rows, a.skipped, a.next.is_some()), (&b.rows, b.skipped, b.next.is_some()), "체결 {page}쪽");
        cursors = [a.next, b.next];
    }
    assert_eq!(cursors, [None, None]);

    let mut cursors: [Option<Cursor>; 2] = [None, None];
    for page in 0..2 {
        let [a, b] = [0, 1].map(|index| sources[index].program_trades_page(code("005930"), today(), cursors[index].clone(), p));
        let (a, b) = (a.await.unwrap(), b.await.unwrap());
        assert_eq!((&a.rows, a.skipped, a.next.is_some()), (&b.rows, b.skipped, b.next.is_some()), "프로그램매매 {page}쪽");
        cursors = [a.next, b.next];
    }
    assert!(pool.supports_past_program_trades() && pool.outage().is_none());
}

fn cursor_lane(token: &str) -> usize {
    token.trim_start_matches("FAKE-TOKEN-lane-").parse().unwrap()
}

#[tokio::test(start_paused = true)]
async fn a_continuation_cursor_goes_back_to_the_lane_that_gave_it() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = pooled(kiwoom.clone(), root.path(), 3, true);
    let first = pool.trades_page(code("005930"), Venue::Combined, None, Priority::Screen).await.unwrap();
    let cursor = first.next.expect("다음 쪽이 있다");
    assert!(cursor.as_str().ends_with(":TRADES2"), "{cursor:?}");
    pool.trades_page(code("005930"), Venue::Combined, Some(cursor), Priority::ScreenBulk).await.unwrap();
    let sent = kiwoom.sent_of("ka10003");
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[1].cont.as_deref(), Some("TRADES2"));
    assert_eq!(sent[1].token, sent[0].token, "다음 쪽은 첫 쪽을 받은 차선의 토큰으로 나간다");
    for _ in 0..4 {
        let again = pool.trades_page(code("005930"), Venue::Combined, None, Priority::Screen).await.unwrap();
        let next = again.next.unwrap();
        pool.trades_page(code("005930"), Venue::Combined, Some(next.clone()), Priority::ScreenBulk).await.unwrap();
        let sent = kiwoom.sent_of("ka10003");
        let (head, tail) = (&sent[sent.len() - 2], &sent[sent.len() - 1]);
        assert_eq!(tail.token, head.token);
        assert!(next.as_str().starts_with(&format!("{}:", cursor_lane(&head.token))), "{next:?}");
    }
    for forged in ["TRADES2", "0:", "+0:TRADES2", "7:TRADES2"] {
        let lost = pool.trades_page(code("005930"), Venue::Combined, Some(Cursor::new(forged)), Priority::ScreenBulk).await;
        assert!(
            matches!(&lost, Err(SourceError::Failed(failure)) if failure.reason == ApiErrorReason::InvalidRequest),
            "잇지 못하는 커서는 첫 쪽부터 다시 받을 수 있게 요청 오류로 돌려준다: {forged:?} {lost:?}"
        );
    }
    assert_eq!(kiwoom.sent_of("ka10003").len(), 10);
}

#[tokio::test(start_paused = true)]
async fn day_summaries_asked_within_the_window_go_out_as_one_ka10095_and_each_gets_its_row() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = Arc::new(pooled(kiwoom.clone(), root.path(), 2, true));
    let alone = single(Arc::new(FixtureKiwoom::default()));
    let codes = ["005930", "000660", "035720", "005930"];
    let asked = codes.map(|text| {
        let pool = pool.clone();
        tokio::spawn(async move { pool.day_summary(code(text), Venue::Combined, Priority::Screen).await })
    });
    let answers: Vec<_> = join_all(asked).await.into_iter().map(|answer| answer.unwrap().unwrap()).collect();
    let sent = kiwoom.sent_of("ka10095");
    assert_eq!(sent.len(), 1, "창 안의 현재가 요청은 한 번에 나간다");
    assert!(sent[0].body.contains("005930_AL|000660_AL|035720_AL"), "{}", sent[0].body);
    for (text, answer) in codes.iter().zip(&answers) {
        assert_eq!(*answer, alone.day_summary(code(text), Venue::Combined, Priority::Screen).await.unwrap(), "{text}");
    }

    sleep(QUOTE_BATCH_WINDOW * 3).await;
    pool.day_summary(code("000660"), Venue::Combined, Priority::Screen).await.unwrap();
    assert_eq!(kiwoom.sent_of("ka10095").len(), 2, "창이 지난 요청은 새 묶음이다");
}

#[tokio::test(start_paused = true)]
async fn a_full_batch_of_a_hundred_codes_leaves_without_waiting_for_the_window() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = Arc::new(pooled(kiwoom.clone(), root.path(), 2, true));
    let started = Instant::now();
    let asked: Vec<_> = (0..101)
        .map(|index| {
            let pool = pool.clone();
            tokio::spawn(async move { pool.day_summary(code(&format!("{:06}", 100 + index)), Venue::Combined, Priority::Screen).await })
        })
        .collect();
    for answer in join_all(asked).await {
        answer.unwrap().unwrap();
    }
    let sent = kiwoom.sent_of("ka10095");
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].body.matches("_AL").count(), 100);
    assert!(sent[0].at - started < QUOTE_BATCH_WINDOW, "가득 찬 묶음은 창을 기다리지 않는다: {:?}", sent[0].at - started);
    assert_eq!(sent[1].body.matches("_AL").count(), 1);
    assert!(sent[1].at - started >= QUOTE_BATCH_WINDOW);
}

#[tokio::test(start_paused = true)]
async fn every_waiter_of_a_batch_gets_the_pool_failure_and_the_outage_is_reported() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = Arc::new(pooled(kiwoom.clone(), root.path(), 2, false));
    let outage = pool.outage();
    assert!(matches!(&outage, Some(SourceError::Failed(failure)) if failure.reason == ApiErrorReason::NotConnected), "{outage:?}");
    let asked = ["005930", "000660"].map(|text| {
        let pool = pool.clone();
        tokio::spawn(async move { pool.day_summary(code(text), Venue::Combined, Priority::Screen).await })
    });
    for answer in join_all(asked).await {
        assert!(matches!(answer.unwrap(), Err(SourceError::Failed(_))));
    }
    assert!(kiwoom.sent_of("ka10095").is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_same_code_on_two_venues_goes_out_once_each_and_matches_the_single_key_source() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = Arc::new(pooled(kiwoom.clone(), root.path(), 2, true));
    let alone = single(Arc::new(FixtureKiwoom::default()));
    let asked = [Venue::Combined, Venue::Krx, Venue::Combined].map(|venue| {
        let pool = pool.clone();
        tokio::spawn(async move { (venue, pool.day_summary(code("005930"), venue, Priority::Screen).await.unwrap()) })
    });
    for answer in join_all(asked).await {
        let (venue, summary) = answer.unwrap();
        assert_eq!(summary, alone.day_summary(code("005930"), venue, Priority::Screen).await.unwrap(), "{venue:?}");
    }
    let sent = kiwoom.sent_of("ka10095");
    assert_eq!(sent.len(), 1);
    assert!(sent[0].body.contains("\"005930_AL|005930\""), "{}", sent[0].body);
}

#[tokio::test(start_paused = true)]
async fn a_waiter_that_leaves_before_the_window_closes_is_not_sent_and_a_batch_nobody_waits_for_is_not_sent() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = Arc::new(pooled(kiwoom.clone(), root.path(), 2, true));
    let ask = |text: &'static str| {
        let pool = pool.clone();
        tokio::spawn(async move { pool.day_summary(code(text), Venue::Combined, Priority::Screen).await })
    };
    let (leaving, staying) = (ask("000660"), ask("005930"));
    sleep(QUOTE_BATCH_WINDOW / 2).await;
    leaving.abort();
    staying.await.unwrap().unwrap();
    let sent = kiwoom.sent_of("ka10095");
    assert_eq!(sent.len(), 1);
    assert!(sent[0].body.contains("\"005930_AL\""), "떠난 쪽의 종목은 보내지 않는다: {}", sent[0].body);

    let alone = ask("035720");
    sleep(QUOTE_BATCH_WINDOW / 2).await;
    alone.abort();
    sleep(QUOTE_BATCH_WINDOW * 3).await;
    assert_eq!(kiwoom.sent_of("ka10095").len(), 1, "아무도 기다리지 않는 묶음은 한도를 쓰지 않는다");
}

#[tokio::test(start_paused = true)]
async fn when_every_lane_is_auth_blocked_the_source_asks_for_an_operator_and_wakes_its_outage_watchers() {
    let root = tempfile::tempdir().unwrap();
    let kiwoom = Arc::new(FixtureKiwoom::default());
    let pool = Arc::new(pooled(kiwoom.clone(), root.path(), 2, true));
    let watcher = {
        let pool = pool.clone();
        tokio::spawn(async move { pool.until_outage().await })
    };
    for lane in 0..2 {
        kiwoom.block(token_of(lane));
    }
    assert!(pool.fundamentals(code("005930"), Priority::Screen).await.is_err());
    let woken = tokio::time::timeout(Duration::from_secs(1), watcher).await.expect("모든 차선이 멈추면 깨운다").unwrap();
    for outage in [Some(woken), pool.outage()] {
        assert!(
            matches!(&outage, Some(SourceError::Failed(failure)) if failure.manual_action_required && failure.reason == ApiErrorReason::AuthBlocked),
            "{outage:?}"
        );
    }
}
