use crate::support;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::{Router, body::Body, http::Request};
use base64::Engine;
use domain::{KstDate, KstTime, Market, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use duckdb::Connection;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use market_time::{Clock, kst};
use server::collected::kind::{CollectedKind, ProgramFlow, TradeTicks};
use server::config::Secret;
use server::http::{AppState, router};
use server::intraday_feed::DEFAULT_PROGRAM_LIMIT;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::shared_data::{CollectorPaths, FlowDescription, FlowRow, FlowWriter, flow_links_path, flow_path};
use server::symbols::{Directory, SymbolDirectory};
use support::{ScriptedReply, ScriptedTransport, fixture};
use tower::ServiceExt;

struct Fixture {
    fake: ScriptedTransport,
    app: Router,
    state: Arc<AppState>,
    hoga_dir: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Fixture {
    async fn start(connected: bool) -> Fixture {
        Self::start_with_collector(connected, false).await
    }

    async fn start_with_collector(connected: bool, collector_enabled: bool) -> Fixture {
        let fake = ScriptedTransport::new();
        let clock = Clock::fake(KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::MIDNIGHT));
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let listed = |code: &str, name: &str, nxt_enabled: bool| SymbolInfo {
            symbol: Symbol::parse(code).unwrap(),
            name: name.into(),
            kind: SymbolKind::Common,
            market: Market::Kospi,
            nxt_enabled,
        };
        symbols.replace(Directory::build(vec![listed("005930", "삼성전자", true), listed("005935", "삼성전자우", false)]));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = server::screener::store::Store::pending_read_only(std::path::PathBuf::new(), 1);
        let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols, db, screener_store: store, stream: (stream, events), static_dir: tmp.path().to_owned(), screener_update_on_connect: false });
        let hoga_dir = tmp.path().join("hoga");
        if collector_enabled {
            state.collector_paths.configure(CollectorPaths::hoga_only(hoga_dir.clone()));
        }
        if connected {
            rest.set_access(Access::Open);
        }
        let app = router(state.clone());
        tokio::time::pause();
        Fixture { fake, app, state, hoga_dir, _tmp: tmp }
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let resp = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = resp.status().as_u16();
        (status, serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }

    fn get_in_background(&self, path: &str) -> tokio::task::JoinHandle<(u16, Value)> {
        let (app, path) = (self.app.clone(), path.to_owned());
        tokio::spawn(async move {
            let resp = app.oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
            let status = resp.status().as_u16();
            (status, serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap())
        })
    }

    async fn until_calls(&self, api_id: &str, count: usize) {
        for _ in 0..100_000 {
            if self.calls(api_id).len() >= count {
                return;
            }
            tokio::task::yield_now().await;
        }
        panic!("{api_id} 호출이 {count}건에 이르지 않았다: {:?}", self.calls(api_id));
    }

    async fn settle(&self) {
        for _ in 0..1_000 {
            tokio::task::yield_now().await;
        }
    }

    fn script_five_pages(&self, api_id: &str, first: &str, last: &str) {
        let page_with_next = |next: &str| {
            let mut page = fixture(first);
            page["_headers"]["next-key"] = json!(next);
            page
        };
        self.fake.respond_with(api_id, 200, page_with_next("PAGE2"));
        for (key, next) in [("PAGE2", "PAGE3"), ("PAGE3", "PAGE4"), ("PAGE4", "PAGE5")] {
            self.fake.respond_with_for_key(api_id, key, 200, page_with_next(next));
        }
        self.fake.respond_with_for_key(api_id, "PAGE5", 200, fixture(last));
    }

    fn calls(&self, api_id: &str) -> Vec<support::Call> {
        self.fake.calls().into_iter().filter(|c| c.api_id == api_id).collect()
    }

    fn script_pages(&self, api_id: &str, first: &str, key: &str, second: &str) {
        self.fake.respond_with(api_id, 200, fixture(first));
        self.fake.respond_with_for_key(api_id, key, 200, fixture(second));
    }
}

const FEEDS: [(&str, &str); 3] = [("order-book", "ka10004"), ("trades", "ka10003"), ("program-trades", "ka90008")];

#[tokio::test]
async fn the_order_book_is_read_from_one_combined_request_by_default() {
    let f = Fixture::start(true).await;
    f.fake.respond_with("ka10004", 200, fixture("ka10004_005930_AL"));
    let (status, body) = f.get("/api/symbols/005930/order-book").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["symbol"], "005930");
    assert_eq!((body["asks"].as_array().unwrap().len(), body["bids"].as_array().unwrap().len()), (9, 10));
    assert_eq!(body["asks"][0], json!({"price": 70_100, "quantity": 1_000}));
    assert_eq!((&body["totalAskQuantity"], &body["totalBidQuantity"], &body["bookTime"], &body["expected"]), (&json!(55_000), &json!(66_000), &json!("15:30:00"), &Value::Null));
    let calls = f.calls("ka10004");
    assert_eq!(calls.iter().map(|c| c.body.clone()).collect::<Vec<_>>(), [json!({"stk_cd": "005930_AL"})]);
    let mut with_expected = fixture("ka10004_005930_AL");
    with_expected["exp_cntr_pric"] = "+70150".into();
    with_expected["exp_cntr_qty"] = "420".into();
    f.fake.respond_with("ka10004", 200, with_expected);
    let (status, body) = f.get("/api/symbols/005930/order-book?venue=nxt").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["expected"], json!({"price": 70_150.0, "qty": 420}));
}

#[tokio::test]
async fn the_order_book_asks_for_the_requested_venue_code() {
    let f = Fixture::start(true).await;
    f.fake.respond_with("ka10004", 200, fixture("ka10004_005930_AL"));
    for query in ["?venue=krx", "?venue=nxt", "?venue=combined", ""] {
        let (status, body) = f.get(&format!("/api/symbols/005930/order-book{query}")).await;
        assert_eq!(status, 200, "{query}: {body}");
    }
    let asked: Vec<_> = f.calls("ka10004").into_iter().map(|c| c.body["stk_cd"].as_str().unwrap().to_owned()).collect();
    assert_eq!(asked, ["005930", "005930_NX", "005930_AL", "005930_AL"]);
}

#[tokio::test]
async fn the_order_book_of_a_symbol_off_nxt_is_always_the_combined_book() {
    let f = Fixture::start(true).await;
    f.fake.respond_with("ka10004", 200, fixture("ka10004_005930_AL"));
    for venue in ["krx", "nxt", "combined"] {
        let (status, body) = f.get(&format!("/api/symbols/005935/order-book?venue={venue}")).await;
        assert_eq!(status, 200, "{venue}: {body}");
    }
    let asked: Vec<_> = f.calls("ka10004").into_iter().map(|c| c.body["stk_cd"].as_str().unwrap().to_owned()).collect();
    assert_eq!(asked, ["005935_AL", "005935_AL", "005935_AL"]);
    let (status, body) = f.get("/api/symbols/005930/order-book?venue=tokyo").await;
    assert_eq!((status, &body["error"]["code"]), (400, &json!("bad_request")));
}

#[tokio::test]
async fn todays_trades_follow_the_continuation_key_and_stop_at_the_limit() {
    let f = Fixture::start(true).await;
    f.script_pages("ka10003", "ka10003_005930_AL_p1", "TRADES2", "ka10003_005930_AL_p2");
    let (status, body) = f.get("/api/symbols/005930/trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!((&body["venue"], &body["skippedRows"]), (&json!("combined"), &json!(1)));
    let seen: Vec<_> = body["trades"].as_array().unwrap().iter().map(|t| (t["time"].as_str().unwrap(), t["quantity"].as_i64().unwrap())).collect();
    assert_eq!(seen, [("15:30:00", 30), ("15:29:59", -12), ("15:29:58", 5), ("15:29:57", 7), ("15:29:56", -8)]);
    assert_eq!(body["trades"][0]["strength"], json!(112.34));
    assert_eq!(body["trades"][1]["strength"], Value::Null);
    assert_eq!(body["trades"][1]["exchange"], "nxt");
    assert_eq!(body["trades"][2]["exchange"], Value::Null);
    assert_eq!(f.calls("ka10003").iter().map(|c| c.next_key.clone()).collect::<Vec<_>>(), [None, Some("TRADES2".to_owned())]);

    let (_, short) = f.get("/api/symbols/005930/trades?limit=2").await;
    assert_eq!(short["trades"].as_array().unwrap().len(), 2);
    assert_eq!(f.calls("ka10003").len(), 3, "앞의 두 쪽 호출에 한도 2의 첫 쪽 한 번만 더해진다. 다음 쪽은 묻지 않는다");
}

#[tokio::test]
async fn one_page_of_trades_ignores_the_continuation_key() {
    let f = Fixture::start(true).await;
    f.script_pages("ka10003", "ka10003_005930_AL_p1", "TRADES2", "ka10003_005930_AL_p2");
    let (status, body) = f.get("/api/symbols/005930/trades?limit=500&pages=1").await;
    assert_eq!(status, 200, "{body}");
    assert!(!body["trades"].as_array().unwrap().is_empty());
    assert_eq!(f.calls("ka10003").iter().map(|c| c.next_key.clone()).collect::<Vec<_>>(), [None], "첫 쪽에 연속조회 키가 있어도 다음 쪽은 묻지 않는다");
}

#[tokio::test]
async fn trades_ask_for_the_requested_venue_and_report_the_combined_fallback() {
    let f = Fixture::start(true).await;
    f.fake.respond_with("ka10003", 200, fixture("ka10003_005930_AL_p2"));
    let (_, nxt) = f.get("/api/symbols/005930/trades?venue=nxt").await;
    let (_, krx) = f.get("/api/symbols/005930/trades?venue=krx").await;
    let (_, fallback) = f.get("/api/symbols/005935/trades?venue=nxt").await;
    assert_eq!((&nxt["venue"], &krx["venue"], &fallback["venue"]), (&json!("nxt"), &json!("krx"), &json!("combined")));
    let asked: Vec<_> = f.calls("ka10003").into_iter().map(|c| c.body["stk_cd"].as_str().unwrap().to_owned()).collect();
    assert_eq!(asked, ["005930_NX", "005930", "005935_AL"]);
    for bad in ["venue=tokyo", "limit=0", "limit=501", "limit=x", "pages=0", "pages=31", "pages=x", "min_amount=-1", "min_amount=x"] {
        let (status, body) = f.get(&format!("/api/symbols/005930/trades?{bad}")).await;
        assert_eq!((status, &body["error"]["code"]), (400, &json!("bad_request")), "{bad}: {body}");
    }
}

#[tokio::test]
async fn trades_min_amount_filters_across_pages_before_limit() {
    let f = Fixture::start(true).await;
    f.script_pages("ka10003", "ka10003_005930_AL_p1", "TRADES2", "ka10003_005930_AL_p2");
    let (status, body) = f.get("/api/symbols/005930/trades?min_amount=1000000").await;
    assert_eq!(status, 200, "{body}");
    let seen: Vec<_> = body["trades"].as_array().unwrap().iter().map(|t| (t["time"].as_str().unwrap(), t["quantity"].as_i64().unwrap())).collect();
    assert_eq!(seen, [("15:30:00", 30)]);
}

#[tokio::test]
async fn program_trades_cover_the_whole_day_in_won() {
    let f = Fixture::start(true).await;
    f.script_pages("ka90008", "ka90008_005930_AL_p1", "PROG2", "ka90008_005930_AL_p2");
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["skippedRows"], 1);
    assert_eq!(body["points"].as_array().unwrap().len(), 3);
    assert_eq!(
        body["points"][0],
        json!({"time": "15:30:00", "price": 70_100, "buyQuantity": 1_200, "sellQuantity": 1_500, "netQuantity": -300, "buyAmount": 84_000_000, "sellAmount": 105_000_000, "netAmount": -21_000_000})
    );
    assert_eq!(body["points"][2]["netAmount"], 1_000_000);
    let calls = f.calls("ka90008");
    assert_eq!(calls[0].body, json!({"stk_cd": "005930_AL", "date": "20261109", "amt_qty_tp": "2"}));
    assert_eq!(calls.iter().map(|c| c.next_key.clone()).collect::<Vec<_>>(), [None, Some("PROG2".to_owned())]);
}

#[tokio::test]
async fn indexes_and_unlisted_symbols_are_rejected_without_asking_kiwoom() {
    let f = Fixture::start(true).await;
    for (route, api_id) in FEEDS {
        for (symbol, want) in [("IDX:001", (400, "bad_request")), ("bad", (400, "bad_request")), ("000660", (404, "unknown_symbol"))] {
            let (status, body) = f.get(&format!("/api/symbols/{symbol}/{route}")).await;
            assert_eq!((status, body["error"]["code"].as_str().unwrap()), want, "{route} {symbol}: {body}");
        }
        assert!(f.calls(api_id).is_empty(), "{route}");
    }
}

#[tokio::test]
async fn before_connecting_every_feed_answers_not_connected() {
    let f = Fixture::start(false).await;
    for (route, api_id) in FEEDS {
        let (status, body) = f.get(&format!("/api/symbols/005930/{route}")).await;
        assert_eq!((status, body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (503, Some("kiwoom_unavailable"), Some("not_connected")), "{route}: {body}");
        assert!(f.calls(api_id).is_empty(), "{route}");
    }
}

#[tokio::test]
async fn simultaneous_identical_requests_reach_kiwoom_once() {
    let f = Fixture::start(true).await;
    f.fake.respond_with("ka10004", 200, fixture("ka10004_005930_AL"));
    f.fake.respond_with("ka10003", 200, fixture("ka10003_005930_AL_p2"));
    f.fake.respond_with("ka90008", 200, fixture("ka90008_005930_AL_p2"));
    for api_id in ["ka10004", "ka10003", "ka90008"] {
        f.fake.delay(api_id, Duration::from_secs(1));
    }
    for (route, api_id) in FEEDS {
        let path = format!("/api/symbols/005930/{route}");
        let (a, b) = tokio::join!(f.get(&path), f.get(&path));
        assert_eq!((a.0, b.0), (200, 200), "{route}: {a:?} {b:?}");
        assert_eq!(a.1, b.1, "{route}");
        assert_eq!(f.calls(api_id).len(), 1, "{route}: 같은 요청이 동시에 오면 키움 호출은 한 번이다");
    }
}

#[tokio::test]
async fn a_success_without_the_rows_is_a_protocol_failure() {
    let f = Fixture::start(true).await;
    for (route, api_id) in FEEDS {
        f.fake.respond_with(api_id, 200, json!({"return_code": 0, "return_msg": "ok"}));
        let (status, body) = f.get(&format!("/api/symbols/005930/{route}")).await;
        assert_eq!((status, &body["error"]["reason"]), (500, &json!("protocol")), "{route}: {body}");
    }
}

fn asked(calls: &[support::Call]) -> Vec<(String, Option<String>)> {
    calls.iter().map(|c| (c.body["stk_cd"].as_str().unwrap().to_owned(), c.next_key.clone())).collect()
}

fn page(code: &str, key: Option<&str>) -> (String, Option<String>) {
    (code.to_owned(), key.map(str::to_owned))
}

#[tokio::test]
async fn the_later_pages_of_trades_leave_two_slots_so_the_next_symbol_is_not_held() {
    let f = Fixture::start(true).await;
    f.script_five_pages("ka10003", "ka10003_005930_AL_p1", "ka10003_005930_AL_p2");
    let long_walk = f.get_in_background("/api/symbols/005930/trades?limit=500");
    f.until_calls("ka10003", 3).await;
    let next_symbol = f.get_in_background("/api/symbols/005935/trades?pages=1");
    f.until_calls("ka10003", 4).await;
    f.settle().await;
    let before_the_window_frees = asked(&f.calls("ka10003"));
    assert_eq!(before_the_window_frees, [page("005930_AL", None), page("005930_AL", Some("PAGE2")), page("005930_AL", Some("PAGE3")), page("005935_AL", None)], "B의 첫 쪽은 A의 넷째 쪽보다 먼저 나간다");
    tokio::time::advance(Duration::from_millis(1049)).await;
    f.settle().await;
    assert_eq!(f.calls("ka10003").len(), 4, "A의 넷째 쪽은 창이 빌 때까지 나가지 않는다");
    tokio::time::advance(Duration::from_millis(2)).await;
    f.until_calls("ka10003", 5).await;
    assert_eq!(asked(&f.calls("ka10003"))[4], page("005930_AL", Some("PAGE4")));
    assert_eq!(next_symbol.await.unwrap().0, 200);
    tokio::time::advance(Duration::from_secs(10)).await;
    assert_eq!(long_walk.await.unwrap().0, 200);
    assert_eq!(f.calls("ka10003").len(), 6);
}

#[tokio::test]
async fn the_later_pages_of_program_trades_leave_two_slots_in_the_window() {
    let f = Fixture::start(true).await;
    f.script_five_pages("ka90008", "ka90008_005930_AL_p1", "ka90008_005930_AL_p2");
    let walk = f.get_in_background("/api/symbols/005930/program-trades?pages=5");
    f.until_calls("ka90008", 1).await;
    f.settle().await;
    assert_eq!(f.calls("ka90008").len(), 1, "둘째 쪽은 창이 빌 때까지 나가지 않는다");
    tokio::time::advance(Duration::from_millis(1049)).await;
    f.settle().await;
    assert_eq!(f.calls("ka90008").len(), 1);
    tokio::time::advance(Duration::from_millis(2)).await;
    f.until_calls("ka90008", 2).await;
    assert_eq!(f.calls("ka90008")[1].next_key.as_deref(), Some("PAGE2"));
    tokio::time::advance(Duration::from_secs(10)).await;
    assert_eq!(walk.await.unwrap().0, 200);
    assert_eq!(f.calls("ka90008").len(), 5);
}

fn program_page_with_rows(count: usize, next_key: Option<&str>) -> Value {
    let rows: Vec<Value> = (0..count)
        .map(|i| {
            let total_secs = 9 * 3600 + i;
            let hh = total_secs / 3600;
            let mm = (total_secs % 3600) / 60;
            let ss = total_secs % 60;
            json!({
                "tm": format!("{hh:02}{mm:02}{ss:02}"),
                "cur_prc": "70000",
                "prm_sell_qty": "10",
                "prm_buy_qty": "30",
                "prm_netprps_qty": "20",
                "prm_sell_amt": "1",
                "prm_buy_amt": "2",
                "prm_netprps_amt": "1",
                "stex_tp": "통합"
            })
        })
        .collect();
    let mut page = json!({
        "stk_tm_prm_trde_trnsn": rows,
        "return_code": 0,
        "return_msg": "ok"
    });
    if let Some(next) = next_key {
        page["_headers"] = json!({"cont-yn": "Y", "next-key": next});
    }
    page
}

#[tokio::test]
async fn default_program_trades_stop_at_three_pages_with_ka90008_window_wait() {
    let f = Fixture::start(true).await;
    f.script_five_pages("ka90008", "ka90008_005930_AL_p1", "ka90008_005930_AL_p2");
    let before = tokio::time::Instant::now();
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert!(tokio::time::Instant::now().duration_since(before) >= Duration::from_millis(2_100));
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["points"].as_array().unwrap().len(), 6);
    assert_eq!(body["skippedRows"], 3);
    assert_eq!(body["truncated"], json!(true));
    assert_eq!(
        f.calls("ka90008").iter().map(|c| c.next_key.clone()).collect::<Vec<_>>(),
        [None, Some("PAGE2".to_owned()), Some("PAGE3".to_owned())]
    );
}

#[tokio::test]
async fn a_program_trades_cursor_continues_from_its_next_key_and_a_malformed_one_is_refused() {
    let f = Fixture::start(true).await;
    f.fake.respond_with("ka90008", 200, program_page_with_rows(DEFAULT_PROGRAM_LIMIT + 1, Some("PAGE2")));
    f.fake.respond_with_for_key("ka90008", "PAGE2", 200, program_page_with_rows(2, None));
    let (status, head) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{head}");
    let cursor = head["nextCursor"].as_str().expect("다음 묶음 커서").to_owned();
    assert!(cursor.ends_with("::PAGE2"), "{cursor}");

    let (status, older) = f.get(&format!("/api/symbols/005930/program-trades?cursor={cursor}")).await;
    assert_eq!(status, 200, "{older}");
    assert_eq!(older["points"].as_array().unwrap().len(), 2);
    assert_eq!((older.get("nextCursor"), older.get("truncated"), older.get("date")), (None, None, None));
    assert_eq!(f.calls("ka90008").iter().map(|c| c.next_key.clone()).collect::<Vec<_>>(), [None, Some("PAGE2".to_owned())]);

    let (status, body) = f.get("/api/symbols/005930/program-trades?cursor=PAGE2").await;
    assert_eq!(status, 400, "{body}");
    assert_eq!(f.calls("ka90008").len(), 2);
}

#[tokio::test]
async fn default_program_trades_stop_after_one_page_when_first_page_reaches_default_limit() {
    let f = Fixture::start(true).await;
    let first_page_rows = DEFAULT_PROGRAM_LIMIT + 1;
    f.fake.respond_with("ka90008", 200, program_page_with_rows(first_page_rows, Some("PAGE2")));
    f.fake.respond_with_for_key("ka90008", "PAGE2", 200, fixture("ka90008_005930_AL_p2"));
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["points"].as_array().unwrap().len(), first_page_rows);
    assert_eq!(body["truncated"], json!(true));
    assert_eq!(f.calls("ka90008").iter().map(|c| c.next_key.clone()).collect::<Vec<_>>(), [None]);
}

#[tokio::test]
async fn program_trades_clear_invalidates_inflight_cache_insert() {
    let f = Fixture::start(true).await;
    let reply = |net_qty: i64| {
        json!({
            "stk_tm_prm_trde_trnsn": [{
                "tm": "090100",
                "cur_prc": "70000",
                "prm_sell_qty": "10",
                "prm_buy_qty": "30",
                "prm_netprps_qty": net_qty.to_string(),
                "prm_sell_amt": "1",
                "prm_buy_amt": "2",
                "prm_netprps_amt": "1",
                "stex_tp": "통합"
            }],
            "return_code": 0,
            "return_msg": "ok"
        })
    };
    f.fake.respond_with("ka90008", 200, reply(20));
    let held = f.fake.hold("ka90008", |call| call.api_id == "ka90008");
    let inflight = f.get_in_background("/api/symbols/005930/program-trades");
    held.arrived().await;
    f.state.program_trades.clear();
    f.fake.respond_with("ka90008", 200, reply(99));
    held.release();
    let (status, first) = inflight.await.unwrap();
    assert_eq!((status, first["points"][0]["netQuantity"].as_i64()), (200, Some(20)));
    let (status, after_reset) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, after_reset["points"][0]["netQuantity"].as_i64()), (200, Some(99)));
    assert_eq!(f.calls("ka90008").len(), 2);
}

#[tokio::test]
async fn program_trades_slow_insert_keeps_newer_other_stock_and_does_not_overwrite_newer_same_stock() {
    let f = Fixture::start(true).await;
    let reply = |net_qty: i64| {
        json!({
            "stk_tm_prm_trde_trnsn": [{
                "tm": "090100",
                "cur_prc": "70000",
                "prm_sell_qty": "10",
                "prm_buy_qty": "30",
                "prm_netprps_qty": net_qty.to_string(),
                "prm_sell_amt": "1",
                "prm_buy_amt": "2",
                "prm_netprps_amt": "1",
                "stex_tp": "통합"
            }],
            "return_code": 0,
            "return_msg": "ok"
        })
    };

    f.fake.respond_with("ka90008", 200, reply(10));
    let held_other = f.fake.hold("ka90008-other", |call| {
        call.api_id == "ka90008" && call.body["stk_cd"].as_str().is_some_and(|code| code.starts_with("005930"))
    });
    let slow_samsung = f.get_in_background("/api/symbols/005930/program-trades");
    held_other.arrived().await;

    tokio::time::advance(Duration::from_secs(2)).await;
    f.fake.respond_with("ka90008", 200, reply(55));
    let (status, fast_other) = f.get("/api/symbols/005935/program-trades").await;
    assert_eq!((status, fast_other["points"][0]["netQuantity"].as_i64()), (200, Some(55)));
    let calls_before_release = f.calls("ka90008").len();

    tokio::time::advance(Duration::from_secs(1)).await;
    held_other.release();
    let (status, slow_body) = slow_samsung.await.unwrap();
    assert_eq!((status, slow_body["points"][0]["netQuantity"].as_i64()), (200, Some(10)));

    let (status, cached_other) = f.get("/api/symbols/005935/program-trades").await;
    assert_eq!((status, cached_other["points"][0]["netQuantity"].as_i64()), (200, Some(55)));
    assert_eq!(f.calls("ka90008").len(), calls_before_release);

    tokio::time::advance(Duration::from_secs(20)).await;
    let mut page1_with_next = reply(11);
    page1_with_next["_headers"] = json!({"cont-yn": "Y", "next-key": "SLOW_P2"});
    f.fake.script(
        "ka90008",
        vec![
            ScriptedReply { status: 200, body: page1_with_next, delay: Duration::ZERO },
            ScriptedReply { status: 200, body: reply(12), delay: Duration::ZERO },
            ScriptedReply { status: 200, body: reply(88), delay: Duration::ZERO },
        ],
    );
    let held_same = f.fake.hold("ka90008-same-p2", |call| {
        call.api_id == "ka90008" && call.next_key.as_deref() == Some("SLOW_P2")
    });
    let slow_same = f.get_in_background("/api/symbols/005930/program-trades");
    held_same.arrived().await;

    tokio::time::advance(Duration::from_secs(2)).await;
    let (status, newer_same) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, newer_same["points"][0]["netQuantity"].as_i64()), (200, Some(88)));
    let calls_after_newer = f.calls("ka90008").len();

    tokio::time::advance(Duration::from_secs(1)).await;
    held_same.release();
    let (status, older_same) = slow_same.await.unwrap();
    assert_eq!((status, older_same["points"][0]["netQuantity"].as_i64()), (200, Some(11)));

    let (status, cached_same) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, cached_same["points"][0]["netQuantity"].as_i64()), (200, Some(88)));
    assert_eq!(f.calls("ka90008").len(), calls_after_newer);
}

#[tokio::test]
async fn program_trades_fall_through_to_source_when_collector_today_flow_is_not_live() {
    let f = Fixture::start_with_collector(true, true).await;
    let shared_dir = f.state.collector_paths.snapshot().shared_dir().unwrap().to_path_buf();
    let at_open = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 1, 0).unix() * 1000;
    let down_at = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 5, 0).unix() * 1000;
    let path = flow_path(&shared_dir, "20261109", ProgramFlow::TYPE_CODE, "005930", "collect-01");
    FlowWriter::open(&path, FlowDescription::new(ProgramFlow::TYPE_CODE, "005930", "20261109", "collect-01", ProgramFlow::fids()))
        .unwrap()
        .append(&[FlowRow {
            recv_ms: at_open,
            values: vec![
                Some("090100".to_owned()),
                Some("70000".to_owned()),
                Some("100".to_owned()),
                Some("7".to_owned()),
                Some("200".to_owned()),
                Some("14".to_owned()),
                Some("100".to_owned()),
                Some("+10".to_owned()),
                Some("+7".to_owned()),
                Some("+1".to_owned()),
            ],
        }])
        .unwrap();
    let links_path = flow_links_path(&shared_dir, "20261109", "collect-01");
    std::fs::create_dir_all(links_path.parent().unwrap()).unwrap();
    std::fs::write(&links_path, format!("{}\n", json!({"t": down_at, "event": "down"}))).unwrap();
    f.fake.respond_with("ka90008", 200, fixture("ka90008_005930_AL_p2"));

    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["points"][0]["netQuantity"], json!(20));
    assert_eq!(f.calls("ka90008").len(), 1);
}

#[tokio::test]
async fn program_trades_cache_reuses_within_ttl_refreshes_after_ttl_and_invalidates_on_generation_or_clear() {
    let f = Fixture::start(true).await;
    let reply = |net_qty: i64| {
        json!({
            "stk_tm_prm_trde_trnsn": [{
                "tm": "090100",
                "cur_prc": "70000",
                "prm_sell_qty": "10",
                "prm_buy_qty": "30",
                "prm_netprps_qty": net_qty.to_string(),
                "prm_sell_amt": "1",
                "prm_buy_amt": "2",
                "prm_netprps_amt": "1",
                "stex_tp": "통합"
            }],
            "return_code": 0,
            "return_msg": "ok"
        })
    };
    f.fake.respond_with("ka90008", 200, reply(20));
    let (status, first) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, first["points"][0]["netQuantity"].as_i64()), (200, Some(20)));
    assert_eq!(f.calls("ka90008").len(), 1);

    tokio::time::advance(Duration::from_secs(14)).await;
    f.fake.respond_with("ka90008", 200, reply(99));
    let (status, cached) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, cached), (200, first));
    assert_eq!(f.calls("ka90008").len(), 1);

    tokio::time::advance(Duration::from_secs(1)).await;
    let (status, refreshed) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, refreshed["points"][0]["netQuantity"].as_i64()), (200, Some(99)));
    assert_eq!(f.calls("ka90008").len(), 2);

    tokio::time::advance(Duration::from_secs(2)).await;
    f.state.generation.advance();
    f.fake.respond_with("ka90008", 200, reply(120));
    let (status, after_generation) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, after_generation["points"][0]["netQuantity"].as_i64()), (200, Some(120)));
    assert_eq!(f.calls("ka90008").len(), 3);

    tokio::time::advance(Duration::from_secs(2)).await;
    f.state.program_trades.clear();
    f.fake.respond_with("ka90008", 200, reply(150));
    let (status, after_clear) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!((status, after_clear["points"][0]["netQuantity"].as_i64()), (200, Some(150)));
    assert_eq!(f.calls("ka90008").len(), 4);

    tokio::time::advance(Duration::from_secs(2)).await;
    f.fake.respond_with("ka90008", 200, json!({"return_code": 0, "return_msg": "ok", "stk_tm_prm_trde_trnsn": []}));
    let (status, empty) = f.get("/api/symbols/005935/program-trades").await;
    assert_eq!((status, empty["points"].as_array().unwrap().len()), (200, 0));
    let calls_after_empty = f.calls("ka90008").len();
    f.fake.respond_with("ka90008", 200, reply(77));
    let (status, after_empty) = f.get("/api/symbols/005935/program-trades").await;
    assert_eq!((status, after_empty["points"][0]["netQuantity"].as_i64()), (200, Some(77)));
    assert!(f.calls("ka90008").len() > calls_after_empty);
}

#[tokio::test]
async fn program_trades_prefer_collector_same_day_even_when_source_is_connected() {
    let f = Fixture::start_with_collector(true, true).await;
    let today_at = kst(KstDate::new(2026, 11, 9).unwrap(), 15, 20, 0).unix();
    write_program_store(&f.hoga_dir, "20261109", today_at);
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body.get("date"), None);
    assert!(f.calls("ka90008").is_empty());
    assert_eq!(
        body["points"],
        json!([{
            "time": "15:20:00",
            "price": 70_500,
            "buyQuantity": 650,
            "sellQuantity": 400,
            "netQuantity": 250,
            "buyAmount": 46_000_000,
            "sellAmount": 28_000_000,
            "netAmount": 18_000_000,
        }])
    );
}

#[tokio::test]
async fn program_trades_reject_invalid_pages_query() {
    let f = Fixture::start(true).await;
    for bad in ["pages=0", "pages=31", "pages=x"] {
        let (status, body) = f.get(&format!("/api/symbols/005930/program-trades?{bad}")).await;
        assert_eq!((status, &body["error"]["code"]), (400, &json!("bad_request")), "{bad}: {body}");
    }
    assert!(f.calls("ka90008").is_empty());
}

fn write_program_store(hoga_dir: &Path, date: &str, recv_s: i64) {
    let folder = hoga_dir.join("store").join(date);
    let parquet = folder.join("0w").join("056.parquet");
    std::fs::create_dir_all(parquet.parent().unwrap()).unwrap();
    let sql = format!(
        "SELECT '005930_AL' AS symbol, {}::BIGINT AS recv_ms, '152000' AS f20, 70500::BIGINT AS f10, 400::BIGINT AS f202, 28::BIGINT AS f204, 650::BIGINT AS f206, 46::BIGINT AS f208, 250::BIGINT AS f210, 50::BIGINT AS f211, 18::BIGINT AS f212, 4::BIGINT AS f213",
        recv_s * 1000
    );
    let connection = Connection::open_in_memory().unwrap();
    connection.execute_batch(&format!("SET threads = 1; COPY ({sql}) TO '{}' (FORMAT parquet)", parquet.display())).unwrap();
    let complete = json!({
        "format_version": 1,
        "verify": {"passed": true, "buckets": 64},
        "raw_files": {"collect-01/1520-000.jsonl.zst": 10},
        "stocks": [{"code": "005930", "key": "collect-01", "registered": true, "received": true, "gaps": [], "handoff": null}],
    });
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
}

#[tokio::test]
async fn program_trades_fall_back_to_latest_collected_closed_day_when_today_is_empty() {
    let f = Fixture::start_with_collector(true, true).await;
    let closed_at = kst(KstDate::new(2026, 11, 6).unwrap(), 15, 20, 0).unix();
    write_program_store(&f.hoga_dir, "20261106", closed_at);
    f.fake.respond_with("ka90008", 200, json!({"return_code": 0, "return_msg": "ok", "stk_tm_prm_trde_trnsn": []}));
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["date"], json!("20261106"));
    assert_eq!(f.calls("ka90008").len(), 1);
    assert_eq!(
        body["points"],
        json!([{
            "time": "15:20:00",
            "price": 70_500,
            "buyQuantity": 650,
            "sellQuantity": 400,
            "netQuantity": 250,
            "buyAmount": 46_000_000,
            "sellAmount": 28_000_000,
            "netAmount": 18_000_000,
        }])
    );
}

#[tokio::test]
async fn program_trades_fall_back_to_previous_trading_day_via_kiwoom_when_collector_is_absent() {
    let f = Fixture::start_with_collector(true, false).await;
    f.fake.script(
        "ka90008",
        vec![
            ScriptedReply {
                status: 200,
                body: json!({"return_code": 0, "return_msg": "ok", "stk_tm_prm_trde_trnsn": []}),
                delay: Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: fixture("ka90008_005930_AL_p2"),
                delay: Duration::ZERO,
            },
        ],
    );
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["date"], json!("20261106"));
    assert_eq!(body["points"].as_array().unwrap().len(), 1);
    let calls = f.calls("ka90008");
    let dates: Vec<&str> = calls.iter().map(|c| c.body["date"].as_str().unwrap()).collect();
    assert_eq!(dates, ["20261109", "20261106"]);
}

#[tokio::test]
async fn program_trades_serve_collected_closed_day_even_when_source_is_disconnected() {
    let f = Fixture::start_with_collector(false, true).await;
    let closed_at = kst(KstDate::new(2026, 11, 6).unwrap(), 15, 20, 0).unix();
    write_program_store(&f.hoga_dir, "20261106", closed_at);
    let (status, body) = f.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["date"], json!("20261106"));
    assert_eq!(body["points"].as_array().unwrap().len(), 1);
    assert!(f.calls("ka90008").is_empty());
}

fn trade_flow_row(recv_ms: i64, hhmmss: &str, price: &str, qty: &str, exchange: Option<&str>) -> FlowRow {
    FlowRow {
        recv_ms,
        values: vec![
            Some(hhmmss.to_owned()),
            Some(price.to_owned()),
            Some(qty.to_owned()),
            None,
            exchange.map(str::to_owned),
        ],
    }
}

fn write_today_trade_flow(f: &Fixture, code: &str, rows: Vec<FlowRow>) {
    let shared_dir = f.state.collector_paths.snapshot().shared_dir().unwrap().to_path_buf();
    let path = flow_path(&shared_dir, "20261109", TradeTicks::TYPE_CODE, code, "collect-01");
    FlowWriter::open(&path, FlowDescription::new(TradeTicks::TYPE_CODE, code, "20261109", "collect-01", TradeTicks::fids()))
        .unwrap()
        .append(&rows)
        .unwrap();
}

fn write_today_links(f: &Fixture, events: &[(i64, &str)]) {
    let shared_dir = f.state.collector_paths.snapshot().shared_dir().unwrap().to_path_buf();
    let path = flow_links_path(&shared_dir, "20261109", "collect-01");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text: String = events.iter().map(|(t, event)| format!("{}\n", json!({"t": t, "event": event}))).collect();
    std::fs::write(path, text).unwrap();
}

fn today_ms(hour: u32, minute: u32, second: u32) -> i64 {
    kst(KstDate::new(2026, 11, 9).unwrap(), hour, minute, second).unix() * 1000
}

#[tokio::test]
async fn older_trades_complete_the_boundary_second_and_walk_the_entire_day_without_duplicates_or_gaps() {
    let f = Fixture::start_with_collector(false, true).await;
    f.state.clock.jump(10 * 3600);
    write_today_links(&f, &[(today_ms(8, 0, 0), "live"), (today_ms(9, 10, 0), "down"), (today_ms(9, 12, 0), "live"), (today_ms(9, 59, 50), "alive")]);
    write_today_trade_flow(
        &f,
        "005930",
        vec![
            trade_flow_row(today_ms(9, 0, 1) + 10, "090001", "70000", "+10", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 1) + 20, "090001", "70100", "-20", Some("NXT")),
            trade_flow_row(today_ms(9, 0, 2) + 10, "090002", "70200", "+30", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 2) + 20, "090002", "70300", "-40", Some("NXT")),
            trade_flow_row(today_ms(9, 0, 2) + 30, "090002", "70400", "+50", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 2) + 40, "090002", "70500", "-60", None),
            trade_flow_row(today_ms(9, 0, 3) + 10, "090003", "70600", "+70", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 5) + 10, "090005", "70700", "-80", Some("NXT")),
            trade_flow_row(today_ms(9, 0, 5) + 20, "090005", "70800", "+90", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 6) + 10, "090006", "70900", "+100", Some("KRX")),
        ],
    );

    let (status, first) = f.get("/api/symbols/005930/trades/older?untilSec=32405&limit=4").await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["symbol"], json!("005930"));
    assert_eq!(first["venue"], json!("combined"));
    assert_eq!(first["coverage"], json!("collected"));
    assert_eq!(first["nextUntilSec"], json!(32_401));
    assert_eq!(first["gaps"], json!([[today_ms(9, 10, 0) / 1000, today_ms(9, 12, 0) / 1000]]));
    let first_rows: Vec<_> = first["trades"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["time"].as_str().unwrap(), row["price"].as_u64().unwrap(), row["quantity"].as_i64().unwrap(), row["exchange"].as_str()))
        .collect();
    assert_eq!(
        first_rows,
        [
            ("09:00:05", 70_800, 90, Some("krx")),
            ("09:00:05", 70_700, -80, Some("nxt")),
            ("09:00:03", 70_600, 70, Some("krx")),
            ("09:00:02", 70_500, -60, None),
            ("09:00:02", 70_400, 50, Some("krx")),
            ("09:00:02", 70_300, -40, Some("nxt")),
            ("09:00:02", 70_200, 30, Some("krx")),
        ]
    );

    let mut walked = Vec::new();
    let mut cursor = Some(32_405u64);
    let mut pages = 0usize;
    while let Some(until_sec) = cursor {
        pages += 1;
        assert!(pages <= 10, "커서가 끝나지 않았다");
        let (status, page) = f.get(&format!("/api/symbols/005930/trades/older?untilSec={until_sec}&limit=2")).await;
        assert_eq!(status, 200, "{page}");
        for row in page["trades"].as_array().unwrap() {
            walked.push((row["time"].as_str().unwrap().to_owned(), row["price"].as_u64().unwrap(), row["quantity"].as_i64().unwrap()));
        }
        cursor = page["nextUntilSec"].as_u64();
    }
    assert_eq!(
        walked,
        [
            ("09:00:05".to_owned(), 70_800, 90),
            ("09:00:05".to_owned(), 70_700, -80),
            ("09:00:03".to_owned(), 70_600, 70),
            ("09:00:02".to_owned(), 70_500, -60),
            ("09:00:02".to_owned(), 70_400, 50),
            ("09:00:02".to_owned(), 70_300, -40),
            ("09:00:02".to_owned(), 70_200, 30),
            ("09:00:01".to_owned(), 70_100, -20),
            ("09:00:01".to_owned(), 70_000, 10),
        ]
    );
    assert!(f.fake.calls().is_empty());
}

#[tokio::test]
async fn older_trades_cap_a_single_boundary_second_at_2000_rows_and_advance_cursor() {
    let f = Fixture::start_with_collector(false, true).await;
    let mut rows = Vec::with_capacity(2_006);
    rows.push(trade_flow_row(today_ms(9, 0, 59), "090059", "70000", "+1", Some("KRX")));
    for index in 0..2_005 {
        rows.push(trade_flow_row(today_ms(9, 1, 0) + (index / 3) as i64, "090100", "70100", "+2", Some("KRX")));
    }
    write_today_trade_flow(&f, "005930", rows);

    let (status, first) = f.get("/api/symbols/005930/trades/older?untilSec=32460&limit=10").await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["trades"].as_array().unwrap().len(), 2_000);
    assert_eq!(first["nextUntilSec"], json!(32_459));

    let (status, second) = f.get("/api/symbols/005930/trades/older?untilSec=32459&limit=10").await;
    assert_eq!(status, 200, "{second}");
    assert_eq!(second["trades"], json!([{"time": "09:00:59", "price": 70_000, "quantity": 1, "exchange": "krx"}]));
    assert_eq!(second["nextUntilSec"], Value::Null);
    assert!(f.fake.calls().is_empty());
}

#[tokio::test]
async fn older_trades_keep_all_boundary_second_rows_when_combined_recv_order_differs_from_hhmmss() {
    let f = Fixture::start_with_collector(false, true).await;
    write_today_trade_flow(
        &f,
        "005930",
        vec![
            trade_flow_row(today_ms(9, 0, 0) + 100, "090000", "70000", "+10", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 1) + 100, "090001", "70100", "+20", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 1) + 900, "090002", "70200", "-30", Some("NXT")),
            trade_flow_row(today_ms(9, 0, 2) + 50, "090001", "70150", "+40", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 2) + 100, "090002", "70250", "+50", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 3) + 100, "090003", "70300", "+60", Some("KRX")),
        ],
    );

    for limit in [2usize, 3usize] {
        let mut walked = Vec::new();
        let mut cursor = Some(32_405u64);
        let mut pages = 0usize;
        while let Some(until_sec) = cursor {
            pages += 1;
            assert!(pages <= 10, "커서가 끝나지 않았다(limit={limit})");
            let (status, page) = f.get(&format!("/api/symbols/005930/trades/older?untilSec={until_sec}&limit={limit}")).await;
            assert_eq!(status, 200, "{page}");
            for row in page["trades"].as_array().unwrap() {
                walked.push((
                    row["time"].as_str().unwrap().to_owned(),
                    row["price"].as_u64().unwrap(),
                    row["quantity"].as_i64().unwrap(),
                    row["exchange"].as_str().map(str::to_owned),
                ));
            }
            cursor = page["nextUntilSec"].as_u64();
        }
        assert_eq!(walked.len(), 6, "limit={limit}: {walked:?}");
        for pair in walked.windows(2) {
            assert!(pair[0].0 >= pair[1].0, "단조 감소 위반(limit={limit}): {walked:?}");
        }
        let mut prices: Vec<u64> = walked.iter().map(|row| row.1).collect();
        prices.sort_unstable();
        assert_eq!(prices, [70_000, 70_100, 70_150, 70_200, 70_250, 70_300], "누락·중복 없음(limit={limit})");
    }
}

#[tokio::test]
async fn older_trades_filter_by_min_won_and_venue_with_non_nxt_fallback() {
    let f = Fixture::start_with_collector(false, true).await;
    write_today_trade_flow(
        &f,
        "005930",
        vec![
            trade_flow_row(today_ms(9, 0, 10), "090010", "100000", "+400", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 20), "090020", "100000", "-100", Some("NXT")),
            trade_flow_row(today_ms(9, 0, 30), "090030", "100000", "-350", Some("NXT")),
            trade_flow_row(today_ms(9, 0, 40), "090040", "100000", "+50", None),
        ],
    );
    write_today_trade_flow(
        &f,
        "005935",
        vec![
            trade_flow_row(today_ms(9, 0, 10), "090010", "50000", "+10", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 20), "090020", "50000", "-20", Some("NXT")),
        ],
    );

    let (status, big_first) = f.get("/api/symbols/005930/trades/older?untilSec=32440&minWon=30000000&limit=1").await;
    assert_eq!(status, 200, "{big_first}");
    assert_eq!(big_first["trades"], json!([{"time": "09:00:30", "price": 100_000, "quantity": -350, "exchange": "nxt"}]));
    assert_eq!(big_first["nextUntilSec"], json!(32_410));

    let (status, krx) = f.get("/api/symbols/005930/trades/older?untilSec=32440&venue=krx").await;
    assert_eq!(status, 200, "{krx}");
    assert_eq!(krx["venue"], json!("krx"));
    assert_eq!(
        krx["trades"],
        json!([
            {"time": "09:00:40", "price": 100_000, "quantity": 50, "exchange": null},
            {"time": "09:00:10", "price": 100_000, "quantity": 400, "exchange": "krx"},
        ])
    );

    let (status, nxt) = f.get("/api/symbols/005930/trades/older?untilSec=32440&venue=nxt").await;
    assert_eq!(status, 200, "{nxt}");
    assert_eq!(nxt["venue"], json!("nxt"));
    assert_eq!(
        nxt["trades"],
        json!([
            {"time": "09:00:30", "price": 100_000, "quantity": -350, "exchange": "nxt"},
            {"time": "09:00:20", "price": 100_000, "quantity": -100, "exchange": "nxt"},
        ])
    );

    let (status, fallback) = f.get("/api/symbols/005935/trades/older?untilSec=32440&venue=nxt").await;
    assert_eq!(status, 200, "{fallback}");
    assert_eq!(fallback["venue"], json!("combined"));
    assert_eq!(fallback["trades"].as_array().unwrap().len(), 2);
    assert!(f.fake.calls().is_empty());
}

#[tokio::test]
async fn older_trades_report_uncollected_symbol_without_kiwoom() {
    let f = Fixture::start_with_collector(false, true).await;
    write_today_trade_flow(&f, "005930", vec![trade_flow_row(today_ms(9, 0, 10), "090010", "70000", "+10", Some("KRX"))]);

    let (status, uncollected) = f.get("/api/symbols/005935/trades/older?untilSec=32460").await;
    assert_eq!(status, 200, "{uncollected}");
    assert_eq!(uncollected["coverage"], json!("symbol_not_collected"));
    assert_eq!(uncollected["trades"], json!([]));
    assert_eq!(uncollected["nextUntilSec"], Value::Null);
    assert_eq!(uncollected["gaps"], json!([]));
    assert!(f.fake.calls().is_empty());
}

#[tokio::test]
async fn older_trades_report_day_not_collected_when_collector_is_absent_without_404() {
    let no_collector = Fixture::start_with_collector(false, false).await;
    let (status, absent) = no_collector.get("/api/symbols/005930/trades/older?untilSec=32460").await;
    assert_eq!(status, 200, "{absent}");
    assert_eq!(absent["coverage"], json!("day_not_collected"));
    assert_eq!(absent["trades"], json!([]));
    assert_eq!(absent["nextUntilSec"], Value::Null);
    assert!(no_collector.fake.calls().is_empty());
}

#[tokio::test]
async fn older_trades_reject_invalid_queries_and_symbols_with_400() {
    let f = Fixture::start_with_collector(false, true).await;
    for path in [
        "/api/symbols/005930/trades/older",
        "/api/symbols/005930/trades/older?untilSec=",
        "/api/symbols/005930/trades/older?untilSec=-1",
        "/api/symbols/005930/trades/older?untilSec=86400",
        "/api/symbols/005930/trades/older?untilSec=abc",
        "/api/symbols/005930/trades/older?untilSec=32400&venue=tokyo",
        "/api/symbols/005930/trades/older?untilSec=32400&minWon=-1",
        "/api/symbols/005930/trades/older?untilSec=32400&minWon=abc",
        "/api/symbols/005930/trades/older?untilSec=32400&limit=0",
        "/api/symbols/005930/trades/older?untilSec=32400&limit=501",
        "/api/symbols/005930/trades/older?untilSec=32400&limit=abc",
        "/api/symbols/IDX:001/trades/older?untilSec=32400",
        "/api/symbols/bad/trades/older?untilSec=32400",
        "/api/symbols/005930/trades/older?untilSec=32400&cursor=",
        "/api/symbols/005930/trades/older?untilSec=32400&cursor=!!!invalid!!!",
    ] {
        let (status, body) = f.get(path).await;
        assert_eq!((status, &body["error"]["code"]), (400, &json!("bad_request")), "{path}: {body}");
    }
    assert!(f.fake.calls().is_empty());
}

fn ka10003_page(rows: &[(&str, &str, &str, &str)], next_key: Option<&str>) -> Value {
    let items: Vec<Value> = rows
        .iter()
        .map(|(tm, price, qty, stex)| {
            json!({
                "tm": tm,
                "cur_prc": price,
                "pred_pre": "+100",
                "pre_rt": "+0.14",
                "cntr_trde_qty": qty,
                "acc_trde_qty": "1000",
                "stex_tp": stex,
            })
        })
        .collect();
    let mut body = json!({
        "cntr_infr": items,
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다",
    });
    if let Some(key) = next_key {
        body["_headers"] = json!({ "cont-yn": "Y", "next-key": key });
    }
    body
}

#[tokio::test]
async fn older_trades_keep_using_collected_ticks_without_kiwoom_even_when_connected() {
    let f = Fixture::start_with_collector(true, true).await;
    write_today_trade_flow(
        &f,
        "005930",
        vec![
            trade_flow_row(today_ms(9, 0, 10), "090010", "70000", "+10", Some("KRX")),
            trade_flow_row(today_ms(9, 0, 20), "090020", "70100", "-20", Some("NXT")),
        ],
    );

    let (status, body) = f.get("/api/symbols/005930/trades/older?untilSec=32460").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["coverage"], json!("collected"));
    assert_eq!(body["source"], json!("collected"));
    assert!(body.get("nextCursor").is_none());
    assert_eq!(body["trades"].as_array().unwrap().len(), 2);
    assert!(f.fake.calls().is_empty());
}

#[tokio::test]
async fn older_trades_fall_back_to_kiwoom_for_uncollected_symbol_without_dropping_mid_page_rows() {
    let f = Fixture::start_with_collector(true, true).await;
    write_today_trade_flow(&f, "005930", vec![trade_flow_row(today_ms(9, 0, 10), "090010", "70000", "+10", Some("KRX"))]);

    f.fake.respond_with(
        "ka10003",
        200,
        ka10003_page(
            &[
                ("153000", "+70100", "+30", "KRX"),
                ("152959", "-70000", "-12", "NXT"),
                ("152959", "+70000", "+5", "KRX"),
                ("152958", "+69900", "+7", "KRX"),
            ],
            Some("P2"),
        ),
    );
    f.fake.respond_with_for_key(
        "ka10003",
        "P2",
        200,
        ka10003_page(
            &[
                ("152958", "-69900", "-8", "NXT"),
                ("152957", "+69800", "+9", "KRX"),
                ("152957", "-69800", "-4", "KRX"),
                ("152956", "+69700", "+6", "KRX"),
            ],
            Some("P3"),
        ),
    );
    f.fake.respond_with_for_key(
        "ka10003",
        "P3",
        200,
        ka10003_page(
            &[
                ("152956", "-69700", "-2", "NXT"),
                ("152955", "+69600", "+11", "KRX"),
            ],
            None,
        ),
    );

    let (status, initial) = f.get("/api/symbols/005935/trades?limit=2").await;
    assert_eq!(status, 200, "{initial}");
    assert_eq!(
        initial["trades"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| (row["time"].as_str().unwrap(), row["quantity"].as_i64().unwrap()))
            .collect::<Vec<_>>(),
        [("15:30:00", 30), ("15:29:59", -12)]
    );
    assert_eq!(initial["nextUntilSec"], json!(55_799));
    let mut cursor = initial["nextCursor"].as_str().map(str::to_owned);
    assert!(cursor.is_some());

    let mut pages = Vec::new();
    let mut until_sec = initial["nextUntilSec"].as_u64();
    while let Some(sec) = until_sec {
        assert!(pages.len() < 10, "커서가 끝나지 않았다");
        let query = match &cursor {
            Some(token) => format!("/api/symbols/005935/trades/older?untilSec={sec}&limit=2&cursor={token}"),
            None => format!("/api/symbols/005935/trades/older?untilSec={sec}&limit=2"),
        };
        let (status, page) = f.get(&query).await;
        assert_eq!(status, 200, "{page}");
        assert_eq!(page["coverage"], json!("symbol_not_collected"));
        assert_eq!(page["source"], json!("api"));
        assert_eq!(page["gaps"], json!([]));
        let page_rows: Vec<_> = page["trades"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| (row["time"].as_str().unwrap().to_owned(), row["quantity"].as_i64().unwrap()))
            .collect();
        pages.push(page_rows);
        until_sec = page["nextUntilSec"].as_u64();
        cursor = page["nextCursor"].as_str().map(str::to_owned);
    }
    assert!(cursor.is_none());
    assert_eq!(
        pages,
        vec![
            vec![("15:29:59".into(), -12), ("15:29:59".into(), 5)],
            vec![("15:29:58".into(), 7), ("15:29:58".into(), -8)],
            vec![("15:29:57".into(), 9), ("15:29:57".into(), -4)],
            vec![("15:29:56".into(), 6), ("15:29:56".into(), -2)],
            vec![("15:29:55".into(), 11)],
        ]
    );
}

#[tokio::test]
async fn older_trades_recover_when_broker_rejects_expired_next_key() {
    let f = Fixture::start_with_collector(true, false).await;
    f.fake.respond_with(
        "ka10003",
        200,
        ka10003_page(
            &[
                ("153000", "+70100", "+30", "KRX"),
                ("152959", "-70000", "-12", "NXT"),
            ],
            Some("EXPIRED"),
        ),
    );
    let (status, initial) = f.get("/api/symbols/005935/trades?pages=1&limit=2").await;
    assert_eq!(status, 200, "{initial}");

    f.fake.respond_with(
        "ka10003",
        200,
        ka10003_page(
            &[
                ("153000", "+70100", "+30", "KRX"),
                ("152959", "-70000", "-12", "NXT"),
            ],
            Some("FRESH2"),
        ),
    );
    f.fake.respond_with_for_key(
        "ka10003",
        "EXPIRED",
        200,
        json!({"return_code": 2, "return_msg": "입력 값 오류입니다[1511:유효하지 않은 연속조회 키]"}),
    );
    f.fake.respond_with_for_key(
        "ka10003",
        "FRESH2",
        200,
        ka10003_page(
            &[
                ("152958", "+69900", "+7", "KRX"),
                ("152957", "-69800", "-4", "KRX"),
            ],
            None,
        ),
    );

    let expired_cursor = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"k":"EXPIRED","s":0}"#);
    let (status, body) = f.get(&format!("/api/symbols/005935/trades/older?untilSec=55798&cursor={expired_cursor}")).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["coverage"], json!("day_not_collected"));
    assert_eq!(body["source"], json!("api"));
    assert_eq!(body["nextUntilSec"], Value::Null);
    assert!(body.get("nextCursor").is_none());
    let rows: Vec<_> = body["trades"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["time"].as_str().unwrap(), row["quantity"].as_i64().unwrap()))
        .collect();
    assert_eq!(rows, [("15:29:58", 7), ("15:29:57", -4)]);
    let asked_keys: Vec<_> = f.calls("ka10003").into_iter().skip(1).map(|c| c.next_key).collect();
    assert_eq!(asked_keys, [Some("EXPIRED".into()), None, Some("FRESH2".into())]);
}

#[tokio::test]
async fn older_trades_api_fallback_uses_screen_bulk_priority_and_rejects_unlisted_symbols() {
    let f = Fixture::start_with_collector(true, false).await;
    let (status, unlisted) = f.get("/api/symbols/000660/trades/older?untilSec=55800").await;
    assert_eq!((status, &unlisted["error"]["code"]), (404, &json!("unknown_symbol")));
    assert!(f.calls("ka10003").is_empty());

    f.script_five_pages("ka10003", "ka10003_005930_AL_p1", "ka10003_005930_AL_p2");
    let (status, _) = f.get("/api/symbols/005935/trades?pages=1").await;
    assert_eq!(status, 200);
    let older_walk = f.get_in_background("/api/symbols/005935/trades/older?untilSec=55800&limit=500");
    f.until_calls("ka10003", 3).await;
    let next_symbol = f.get_in_background("/api/symbols/005930/trades?pages=1");
    f.until_calls("ka10003", 4).await;
    f.settle().await;
    assert_eq!(
        asked(&f.calls("ka10003")),
        [page("005935_AL", None), page("005935_AL", None), page("005935_AL", Some("PAGE2")), page("005930_AL", None)]
    );
    assert_eq!(next_symbol.await.unwrap().0, 200);
    tokio::time::advance(Duration::from_secs(10)).await;
    let (status, body) = older_walk.await.unwrap();
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["source"], json!("api"));
}

#[tokio::test]
async fn older_trades_advance_cursor_after_thirty_filtered_pages_in_same_second() {
    let f = Fixture::start_with_collector(true, false).await;
    let small_rows = &[("152959", "+70000", "+1", "KRX"), ("152959", "+70000", "-2", "NXT")];
    f.fake.respond_with("ka10003", 200, ka10003_page(small_rows, Some("P2")));
    for index in 2..=30 {
        let key = format!("P{index}");
        let next = format!("P{}", index + 1);
        f.fake.respond_with_for_key("ka10003", &key, 200, ka10003_page(small_rows, Some(&next)));
    }
    f.fake.respond_with_for_key(
        "ka10003",
        "P31",
        200,
        ka10003_page(
            &[
                ("152959", "+100000", "+500", "KRX"),
                ("152958", "+100000", "-400", "NXT"),
            ],
            None,
        ),
    );

    let (status, first) = f.get("/api/symbols/005935/trades/older?untilSec=55799&minWon=30000000&limit=10").await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["source"], json!("api"));
    assert_eq!(first["trades"], json!([]));
    assert_eq!(first["nextUntilSec"], json!(55_799));
    let next_cursor = first["nextCursor"].as_str().expect("30쪽을 걸러도 다음 커서가 있어야 한다");
    let decoded: Value = serde_json::from_slice(&base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(next_cursor).unwrap()).unwrap();
    assert_eq!(decoded, json!({"k": "P31"}));
    assert_eq!(f.calls("ka10003").len(), 30);

    let (status, second) = f
        .get(&format!("/api/symbols/005935/trades/older?untilSec=55799&minWon=30000000&limit=10&cursor={next_cursor}"))
        .await;
    assert_eq!(status, 200, "{second}");
    assert_eq!(second["source"], json!("api"));
    assert_eq!(second["nextUntilSec"], Value::Null);
    assert!(second.get("nextCursor").is_none());
    let rows: Vec<_> = second["trades"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["time"].as_str().unwrap(), row["quantity"].as_i64().unwrap()))
        .collect();
    assert_eq!(rows, [("15:29:59", 500), ("15:29:58", -400)]);
    assert_eq!(f.calls("ka10003").len(), 31);
    assert_eq!(f.calls("ka10003").last().unwrap().next_key.as_deref(), Some("P31"));
}

async fn older_trades_with(access: Access) -> (u16, Value) {
    let f = Fixture::start_with_collector(false, true).await;
    f.state.rest.set_access(access);
    f.state.clock.jump(10 * 3600);
    f.get("/api/symbols/005930/trades/older?untilSec=32405&limit=4").await
}

#[tokio::test]
async fn older_trades_answer_empty_when_the_link_is_closed() {
    let (status, body) = older_trades_with(Access::Closed).await;
    assert_eq!((status, body["trades"].as_array().map(Vec::len)), (200, Some(0)), "{body}");
}

#[tokio::test]
async fn older_trades_answer_empty_when_the_link_is_interrupted_by_the_upstream() {
    let (status, body) = older_trades_with(Access::Interrupted { retry_at: None }).await;
    assert_eq!((status, body["trades"].as_array().map(Vec::len)), (200, Some(0)), "{body}");
}
