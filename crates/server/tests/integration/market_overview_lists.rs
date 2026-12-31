use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, KstTime, Market, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use futures::future::BoxFuture;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use market_time::Clock;
use server::config::Secret;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::shared_data::{Broker, DataKind, Header, SnapshotBody, SnapshotRow, SourceKey, write_snapshot};
use server::symbols::{Directory, SymbolDirectory};
use tower::ServiceExt;

const MONDAY: u8 = 9;

fn at(h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, MONDAY).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
}

#[derive(Debug, Clone, PartialEq)]
struct Sent {
    api_id: String,
    body: Value,
    next_key: Option<String>,
}

struct Route {
    api_id: &'static str,
    wanted: Vec<(&'static str, &'static str)>,
    next_key: Option<&'static str>,
    reply: Value,
    reply_next_key: Option<&'static str>,
}

#[derive(Default)]
struct FakeKiwoom {
    routes: Mutex<Vec<Route>>,
    sent: Mutex<Vec<Sent>>,
    unscripted: Mutex<Vec<String>>,
}

impl FakeKiwoom {
    fn reply(&self, api_id: &'static str, wanted: &[(&'static str, &'static str)], reply: Value) {
        self.page(api_id, wanted, None, reply, None);
    }

    fn page(&self, api_id: &'static str, wanted: &[(&'static str, &'static str)], next_key: Option<&'static str>, reply: Value, reply_next_key: Option<&'static str>) {
        let mut routes = self.routes.lock().unwrap();
        routes.retain(|route| !(route.api_id == api_id && route.next_key == next_key && route.wanted == wanted));
        routes.push(Route { api_id, wanted: wanted.to_vec(), next_key, reply, reply_next_key });
    }

    fn sent_to(&self, api_id: &str) -> Vec<Sent> {
        self.sent.lock().unwrap().iter().filter(|sent| sent.api_id == api_id).cloned().collect()
    }

    fn market_api_ids(&self) -> Vec<String> {
        self.sent.lock().unwrap().iter().map(|sent| sent.api_id.clone()).collect()
    }
}

struct SharedFake(Arc<FakeKiwoom>);

impl Transport for SharedFake {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = req.api_id.as_str().to_owned();
        let body: Value = serde_json::from_str(req.body.expose()).unwrap();
        let next_key = req.cont.as_ref().map(|key| key.as_str().to_owned());
        if api_id == "au10001" {
            let reply = json!({"return_code": 0, "token": "test-token", "expires_dt": "20991231000000"});
            return Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body: reply.to_string() }) });
        }
        self.0.sent.lock().unwrap().push(Sent { api_id: api_id.clone(), body: body.clone(), next_key: next_key.clone() });
        let routes = self.0.routes.lock().unwrap();
        let found = routes.iter().find(|route| {
            route.api_id == api_id && route.next_key == next_key.as_deref() && route.wanted.iter().all(|(field, value)| body[*field].as_str() == Some(*value))
        });
        let Some(route) = found else {
            self.0.unscripted.lock().unwrap().push(format!("{api_id}: {body} ({next_key:?})"));
            return Box::pin(async { Err(TransportError::refused()) });
        };
        let response = HttpResponse { status: 200, next_key: route.reply_next_key.map(str::to_owned), body: route.reply.to_string() };
        Box::pin(async move { Ok(response) })
    }
}

struct Harness {
    app: Router,
    state: Arc<AppState>,
    clock: Clock,
    fake: Arc<FakeKiwoom>,
    shared: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Harness {
    async fn start() -> Harness {
        let fake = Arc::new(FakeKiwoom::default());
        let clock = Clock::frozen(at(10, 0, 0));
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(Arc::new(SharedFake(fake.clone())), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let listed = |code: &str, name: &str| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: name.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true };
        symbols.replace(Directory::build(vec![listed("005930", "삼성전자"), listed("000660", "SK하이닉스"), SymbolInfo { kind: SymbolKind::Etf, ..listed("069500", "KODEX 200") }]));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let state = application(ApplicationInputs { rest: rest.clone(), clock: clock.clone(), symbols, db, screener_store: store, stream: (stream, events), static_dir: tmp.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(Access::Open);
        let shared = tmp.path().join("shared");
        let app = router(state.clone());
        tokio::time::pause();
        Harness { app, state, clock, fake, shared, _tmp: tmp }
    }

    async fn publish_quotes(&self, rows: &[(&str, u64, u64)]) {
        self.state.shared_data.enable(self.shared.clone());
        let as_of = at(9, 59, 30).unix();
        let stocks: Vec<SnapshotRow> = rows
            .iter()
            .map(|(code, current_won, base_won)| SnapshotRow {
                code: (*code).to_owned(),
                day: "20261109".to_owned(),
                current_won: *current_won,
                base_won: *base_won,
                open_won: *base_won,
                high_won: *current_won.max(base_won),
                low_won: *current_won.min(base_won),
                volume: 10_000,
                traded_million_won: 100,
                traded_at: Some(as_of),
            })
            .collect();
        let header = Header::new(DataKind::SnapshotCombined, KstDate::new(2026, 11, MONDAY).unwrap(), as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
        write_snapshot(&self.shared, header, SnapshotBody { closing: false, requested: stocks.len() as u32, missing: 0, stocks, indices: vec![] }).unwrap();
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap())
    }

    async fn ok(&self, path: &str) -> Value {
        let (status, body) = self.get(path).await;
        assert_eq!(status, 200, "{body}");
        assert!(self.fake.unscripted.lock().unwrap().is_empty(), "{:?}", self.fake.unscripted.lock().unwrap());
        body
    }
}

fn net_rows(rows: &[(&str, &str, &str)]) -> Value {
    let rows: Vec<Value> = rows.iter().map(|(code, name, net)| json!({"stk_cd": code, "stk_nm": name, "sel_qty": "-100", "buy_qty": "+100", "netslmt": net})).collect();
    json!({"opmr_invsr_trde_upper": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn period_rows(rows: &[(&str, &str, &str)]) -> Value {
    let rows: Vec<Value> = rows.iter().map(|(code, name, amount)| json!({"stk_cd": code, "stk_nm": name, "netslmt_amt": amount})).collect();
    json!({"invsr_daly_trde_stk": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn script_net_leaders(fake: &FakeKiwoom) {
    fake.reply("ka10058", &[("strt_dt", "20261109"), ("end_dt", "20261109")], period_rows(&[]));
    fake.reply(
        "ka10065",
        &[("mrkt_tp", "001"), ("trde_tp", "1")],
        net_rows(&[
            ("005930", "삼성전자", "+4,000"),
            ("000660", "SK하이닉스", "+3,500"),
            ("035420", "NAVER", "+3,000"),
            ("005380", "현대차", "+2,500"),
            ("051910", "LG화학", "+2,000"),
            ("006400", "삼성SDI", "+1,500"),
            ("035720", "카카오", "+1,000"),
        ]),
    );
    fake.reply("ka10065", &[("mrkt_tp", "001"), ("trde_tp", "2")], net_rows(&[("005930_AL", "삼성전자", "-9,000"), ("000660", "SK하이닉스", "-100")]));
    fake.reply("ka10065", &[("mrkt_tp", "101"), ("trde_tp", "1")], net_rows(&[("247540", "에코프로비엠", "+250")]));
    fake.reply("ka10065", &[("mrkt_tp", "101"), ("trde_tp", "2")], net_rows(&[("086520", "에코프로", "-2,500")]));
}

#[tokio::test]
async fn net_leaders_of_one_day_fall_back_to_ka10065_while_the_confirmed_list_is_empty_and_keep_five_rows_with_rates_from_the_server_quotes() {
    let h = Harness::start().await;
    script_net_leaders(&h.fake);
    h.publish_quotes(&[("005930", 70_000, 68_000), ("000660", 190_000, 200_000)]).await;
    let body = h.ok("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!(body["investor"], "foreign");
    assert_eq!(body["source"], "kiwoom");
    assert_eq!(body["receivedAt"], at(10, 0, 0).unix());
    let names = |side: &Value| side.as_array().unwrap().iter().map(|row| row["name"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!(names(&body["kospi"]["netBuy"]), ["삼성전자", "SK하이닉스", "NAVER", "현대차", "LG화학"]);
    assert_eq!(names(&body["kospi"]["netSell"]), ["삼성전자", "SK하이닉스"]);
    assert_eq!(names(&body["kosdaq"]["netBuy"]), ["에코프로비엠"]);
    assert_eq!(names(&body["kosdaq"]["netSell"]), ["에코프로"]);
    let first = &body["kospi"]["netBuy"][0];
    assert_eq!((first["code"].as_str(), first["netEok"].as_f64()), (Some("005930"), Some(40.0)));
    assert!((first["changeRate"].as_f64().unwrap() - (70_000.0 - 68_000.0) / 68_000.0 * 100.0).abs() < 1e-9);
    assert!((body["kospi"]["netBuy"][1]["changeRate"].as_f64().unwrap() - -5.0).abs() < 1e-9);
    assert_eq!(body["kospi"]["netBuy"][2]["changeRate"], Value::Null, "서버에 시세가 없는 종목은 null이다");
    assert_eq!(body["kospi"]["netSell"][0]["netEok"].as_f64(), Some(-90.0));
    assert_eq!(body["kospi"]["netSell"][0]["code"], "005930");
    assert_eq!(body["kosdaq"]["netSell"][0]["netEok"].as_f64(), Some(-25.0));

    let sent = h.fake.sent_to("ka10065");
    let mut combos: Vec<_> = sent.iter().map(|call| (call.body["mrkt_tp"].as_str().unwrap().to_owned(), call.body["trde_tp"].as_str().unwrap().to_owned())).collect();
    combos.sort();
    assert_eq!(combos, [("001".to_owned(), "1".to_owned()), ("001".to_owned(), "2".to_owned()), ("101".to_owned(), "1".to_owned()), ("101".to_owned(), "2".to_owned())]);
    assert!(sent.iter().all(|call| call.body["orgn_tp"] == "9000" && call.body["amt_qty_tp"] == "1" && call.next_key.is_none()));
    assert_eq!(h.fake.sent_to("ka10058").len(), 4);
    assert_eq!(h.fake.market_api_ids().len(), 8, "두 목록 말고 키움을 부르지 않는다: {:?}", h.fake.market_api_ids());
}

#[tokio::test]
async fn net_leaders_have_null_rates_without_server_quotes_and_answer_from_cache_for_sixty_seconds() {
    let h = Harness::start().await;
    script_net_leaders(&h.fake);
    let body = h.ok("/api/market-overview/net-leaders?investor=pensionFund").await;
    assert!(body["kospi"]["netBuy"].as_array().unwrap().iter().all(|row| row["changeRate"].is_null()));
    assert!(h.fake.sent_to("ka10065").iter().all(|call| call.body["orgn_tp"] == "6000"));
    assert_eq!(h.fake.sent_to("ka10065").len(), 4);

    h.clock.jump(59);
    let again = h.ok("/api/market-overview/net-leaders?investor=pensionFund").await;
    assert_eq!(again["receivedAt"], body["receivedAt"]);
    assert_eq!(h.fake.sent_to("ka10065").len(), 4, "60초 안에는 다시 받지 않는다");

    h.ok("/api/market-overview/net-leaders?investor=institution").await;
    assert_eq!(h.fake.sent_to("ka10065").len(), 8, "다른 주체는 따로 받는다");
    assert!(h.fake.sent_to("ka10065")[4..].iter().all(|call| call.body["orgn_tp"] == "9999"));

    h.clock.jump(2);
    let later = h.ok("/api/market-overview/net-leaders?investor=pensionFund").await;
    assert_eq!(h.fake.sent_to("ka10065").len(), 12, "60초가 지나면 다시 받는다");
    assert_eq!(later["receivedAt"], at(10, 1, 1).unix());
}

#[tokio::test]
async fn net_leaders_refuse_a_missing_or_unknown_investor_and_period() {
    let h = Harness::start().await;
    for path in ["/api/market-overview/net-leaders", "/api/market-overview/net-leaders?investor=foreignFirm", "/api/market-overview/net-leaders?investor=bogus", "/api/market-overview/net-leaders?investor=foreign&period=7"] {
        let (status, body) = h.get(path).await;
        assert_eq!((status, body["error"]["code"].as_str()), (400, Some("bad_request")), "{path}: {body}");
    }
    assert!(h.fake.market_api_ids().is_empty());
}

#[tokio::test]
async fn net_leaders_of_several_trading_days_ask_ka10058_for_the_range_and_leave_out_etfs() {
    let h = Harness::start().await;
    h.fake.reply("ka10058", &[("mrkt_tp", "001"), ("trde_tp", "2")], period_rows(&[("069500", "KODEX 200", "+90000"), ("005930_AL", "삼성전자", "+65400"), ("000660", "SK하이닉스", "+14000")]));
    h.fake.reply("ka10058", &[("mrkt_tp", "001"), ("trde_tp", "1")], period_rows(&[("000660", "SK하이닉스", "-233603")]));
    h.fake.reply("ka10058", &[("mrkt_tp", "101")], period_rows(&[]));
    let body = h.ok("/api/market-overview/net-leaders?investor=privateFund&period=5").await;
    assert_eq!((body["investor"].as_str(), body["period"].as_str()), (Some("privateFund"), Some("5")));
    let bought: Vec<_> = body["kospi"]["netBuy"].as_array().unwrap().iter().map(|row| (row["name"].as_str().unwrap(), row["netEok"].as_f64().unwrap())).collect();
    assert_eq!(bought, [("삼성전자", 654.0), ("SK하이닉스", 140.0)]);
    assert_eq!(body["kospi"]["netSell"][0]["netEok"].as_f64(), Some(-2336.03));
    let sent = h.fake.sent_to("ka10058");
    assert_eq!(sent.len(), 4);
    assert!(sent.iter().all(|call| call.body["strt_dt"] == "20261103" && call.body["end_dt"] == "20261109" && call.body["invsr_tp"] == "3100" && call.body["stex_tp"] == "3"), "{sent:?}");
    assert!(h.fake.sent_to("ka10065").is_empty());
}

#[tokio::test]
async fn net_leaders_of_one_day_use_the_confirmed_list_when_it_has_rows() {
    let h = Harness::start().await;
    h.fake.reply("ka10058", &[], period_rows(&[("005930", "삼성전자", "+278300")]));
    let body = h.ok("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!(body["kospi"]["netBuy"][0]["netEok"].as_f64(), Some(2783.0));
    assert!(h.fake.sent_to("ka10065").is_empty());
}

#[tokio::test]
async fn net_leaders_before_the_open_end_at_the_previous_trading_day() {
    let h = Harness::start().await;
    h.clock.jump(-2 * 60 * 60);
    h.fake.reply("ka10058", &[], period_rows(&[("005930", "삼성전자", "+100")]));
    h.ok("/api/market-overview/net-leaders?investor=foreign&period=3").await;
    assert!(h.fake.sent_to("ka10058").iter().all(|call| call.body["strt_dt"] == "20261104" && call.body["end_dt"] == "20261106"));
}

fn limit_rows(rows: &[(&str, &str, &str, &str, &str)]) -> Value {
    let rows: Vec<Value> = rows.iter().map(|(code, name, price, rate, count)| json!({"stk_cd": code, "stk_nm": name, "cur_prc": price, "flu_rt": rate, "cnt": count})).collect();
    json!({"updown_pric": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn extreme_rows(rows: &[(&str, &str, &str, &str)]) -> Value {
    let rows: Vec<Value> = rows.iter().map(|(code, name, price, rate)| json!({"stk_cd": code, "stk_nm": name, "cur_prc": price, "flu_rt": rate, "high_pric": price, "low_pric": price})).collect();
    json!({"ntl_pric": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn surge_rows(rows: &[(&str, &str, &str, &str, &str)]) -> Value {
    let rows: Vec<Value> = rows.iter().map(|(code, name, price, rate, surge)| json!({"stk_cd": code, "stk_nm": name, "cur_prc": price, "flu_rt": rate, "now_trde_qty": "1,000", "sdnin_qty": "+500", "sdnin_rt": surge})).collect();
    json!({"trde_qty_sdnin": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn vi_rows(rows: &[(&str, &str, &str, &str, &str, &str)]) -> Value {
    let rows: Vec<Value> = rows
        .iter()
        .map(|(code, name, at, applied, static_rate, count)| {
            json!({"stk_cd": code, "stk_nm": name, "motn_pric": "1000", "trde_cntr_proc_time": at, "virelis_time": "000000", "static_stdpc": "900", "static_dispty_rt": static_rate, "dynm_dispty_rt": "0.00", "viaplc_tp": applied, "vimotn_cnt": count})
        })
        .collect();
    json!({"motn_stk": rows, "return_code": 0, "return_msg": "정상적으로 처리되었습니다"})
}

fn script_featured(fake: &FakeKiwoom) {
    fake.page(
        "ka10017",
        &[("updown_tp", "1")],
        None,
        limit_rows(&[("005930", "삼성전자", "+71,200", "+29.98", "3"), ("000660", "SK하이닉스", "+190,000", "+29.99", "2")]),
        Some("LIMIT-NEXT"),
    );
    fake.page("ka10017", &[("updown_tp", "1")], Some("LIMIT-NEXT"), limit_rows(&[("035420", "NAVER", "+250,000", "+30.00", "1")]), None);
    fake.reply("ka10017", &[("updown_tp", "4")], limit_rows(&[("247540", "에코프로비엠", "-100,000", "-29.90", "1")]));
    fake.reply(
        "ka10016",
        &[("ntl_tp", "1")],
        extreme_rows(&[
            ("005930", "삼성전자", "+71,200", "+1.25"),
            ("000660", "SK하이닉스", "+190,000", "+2.50"),
            ("035420", "NAVER", "+250,000", "+0.50"),
            ("005380", "현대차", "+300,000", "+0.10"),
            ("051910", "LG화학", "+400,000", "+3.00"),
            ("006400", "삼성SDI", "+500,000", "+4.00"),
            ("035720", "카카오", "+50,000", "+5.00"),
        ]),
    );
    fake.reply("ka10016", &[("ntl_tp", "2")], extreme_rows(&[]));
    fake.reply("ka10023", &[("mrkt_tp", "000")], surge_rows(&[("005930", "삼성전자", "-71,200", "-3.21", "+250.00"), ("000660", "SK하이닉스", "+120,500", "+0.42", "+120.50")]));
    fake.reply(
        "ka10054",
        &[("mrkt_tp", "000")],
        vi_rows(&[
            ("005930", "삼성전자", "093100", "정적", "+10.00", "2"),
            ("005930", "삼성전자", "100000", "동적", "0.00", "2"),
            ("000660", "SK하이닉스", "091500", "", "+10.00", "1"),
        ]),
    );
}

#[tokio::test]
async fn featured_asks_each_tr_with_the_krx_all_market_body_and_reads_every_card() {
    let h = Harness::start().await;
    script_featured(&h.fake);
    h.publish_quotes(&[("005930", 70_000, 68_000), ("000660", 190_000, 200_000)]).await;
    let body = h.ok("/api/market-overview/featured").await;
    assert_eq!(body["source"], "kiwoom");
    assert_eq!(body["receivedAt"], at(10, 0, 0).unix());

    assert_eq!(body["limitUp"]["status"], "ok");
    let limit_up = &body["limitUp"]["value"];
    assert_eq!(limit_up["total"], 3, "연속 조회한 두 쪽의 줄을 모두 센다");
    assert_eq!(limit_up["truncated"], false);
    let summary = |list: &Value| list["stocks"].as_array().unwrap().iter().map(|stock| (stock["code"].as_str().unwrap().to_owned(), stock["price"].as_i64(), stock["changeRate"].as_f64(), stock["note"].clone())).collect::<Vec<_>>();
    assert_eq!(
        summary(limit_up),
        [
            ("005930".to_owned(), Some(71_200), Some(29.98), json!({"kind": "limitStreak", "days": 3})),
            ("000660".to_owned(), Some(190_000), Some(29.99), json!({"kind": "limitStreak", "days": 2})),
            ("035420".to_owned(), Some(250_000), Some(30.0), json!({"kind": "limitStreak", "days": 1})),
        ]
    );
    assert_eq!(limit_up["stocks"][0]["name"], "삼성전자");
    assert_eq!(body["limitDown"]["status"], "ok");
    assert_eq!(body["limitDown"]["value"]["total"], 1);
    assert_eq!(summary(&body["limitDown"]["value"]), [("247540".to_owned(), Some(100_000), Some(-29.9), json!({"kind": "limitStreak", "days": 1}))]);

    assert_eq!(body["newHigh"]["status"], "ok");
    assert_eq!(body["newHigh"]["value"]["total"], 7);
    assert_eq!(body["newHigh"]["value"]["stocks"].as_array().unwrap().len(), 5, "카드에는 다섯 줄만 싣는다");
    assert_eq!(body["newHigh"]["value"]["stocks"][0]["note"], json!({"kind": "newExtreme", "days": 250}));
    assert_eq!(body["newLow"], json!({"status": "ok", "value": {"total": 0, "truncated": false, "stocks": []}}));

    assert_eq!(body["volumeSurge"]["status"], "ok");
    assert_eq!(body["volumeSurge"]["value"]["total"], 2);
    assert_eq!(summary(&body["volumeSurge"]["value"])[0], ("005930".to_owned(), Some(71_200), Some(-3.21), json!({"kind": "volumeSurge", "surgeRate": 250.0})));

    assert_eq!(body["vi"]["status"], "ok");
    let vi = &body["vi"]["value"];
    assert_eq!(vi["total"], 2, "같은 종목의 발동은 가장 늦은 줄 하나로 센다");
    assert_eq!(
        vi["stocks"][0],
        json!({"code": "005930", "name": "삼성전자", "price": 70_000, "changeRate": (70_000.0 - 68_000.0) / 68_000.0 * 100.0, "note": {"kind": "vi", "viKind": "dynamic", "at": at(10, 0, 0).unix(), "count": 2}})
    );
    assert_eq!(vi["stocks"][1]["note"], json!({"kind": "vi", "viKind": "static", "at": at(9, 15, 0).unix(), "count": 1}));
    assert_eq!(vi["stocks"][1]["changeRate"].as_f64(), Some(-5.0));

    let bodies = |id: &str| h.fake.sent_to(id).into_iter().map(|call| (call.body, call.next_key)).collect::<Vec<_>>();
    let limit = |updown_tp: &str| json!({"mrkt_tp": "000", "updown_tp": updown_tp, "sort_tp": "2", "stk_cnd": "0", "trde_qty_tp": "00000", "crd_cnd": "0", "trde_gold_tp": "0", "stex_tp": "1"});
    let mut limit_calls = bodies("ka10017");
    limit_calls.sort_by_key(|(body, next)| (body["updown_tp"].as_str().unwrap().to_owned(), next.clone()));
    assert_eq!(limit_calls, [(limit("1"), None), (limit("1"), Some("LIMIT-NEXT".to_owned())), (limit("4"), None)]);
    let extreme = |ntl_tp: &str| json!({"mrkt_tp": "000", "ntl_tp": ntl_tp, "high_low_close_tp": "1", "stk_cnd": "0", "trde_qty_tp": "00000", "crd_cnd": "0", "updown_incls": "1", "dt": "250", "stex_tp": "1"});
    let mut extreme_calls = bodies("ka10016");
    extreme_calls.sort_by_key(|(body, _)| body["ntl_tp"].as_str().unwrap().to_owned());
    assert_eq!(extreme_calls, [(extreme("1"), None), (extreme("2"), None)]);
    assert_eq!(bodies("ka10023"), [(json!({"mrkt_tp": "000", "sort_tp": "2", "tm_tp": "2", "trde_qty_tp": "5", "stk_cnd": "0", "pric_tp": "0", "stex_tp": "1"}), None)]);
    assert_eq!(h.fake.sent_to("ka10054").len(), 1);
    let vi_body = &h.fake.sent_to("ka10054")[0].body;
    assert_eq!((vi_body["mrkt_tp"].as_str(), vi_body["stex_tp"].as_str(), vi_body["motn_tp"].as_str()), (Some("000"), Some("1"), Some("0")));
    assert_eq!(h.fake.market_api_ids().len(), 7, "여섯 목록과 연속 조회 한 번만 부른다: {:?}", h.fake.market_api_ids());
}

#[tokio::test]
async fn featured_leaves_vi_prices_null_without_server_quotes_and_answers_from_cache_for_sixty_seconds() {
    let h = Harness::start().await;
    script_featured(&h.fake);
    let body = h.ok("/api/market-overview/featured").await;
    assert_eq!(body["vi"]["value"]["stocks"][0]["price"], Value::Null);
    assert_eq!(body["vi"]["value"]["stocks"][0]["changeRate"], Value::Null);
    assert_eq!(body["limitUp"]["value"]["stocks"][0]["price"], 71_200, "목록이 값을 주는 카드는 그 값을 쓴다");
    let calls = h.fake.market_api_ids().len();
    h.clock.jump(30);
    h.ok("/api/market-overview/featured").await;
    assert_eq!(h.fake.market_api_ids().len(), calls);
    h.clock.jump(31);
    h.ok("/api/market-overview/featured").await;
    assert_eq!(h.fake.market_api_ids().len(), calls * 2);
}

#[tokio::test]
async fn featured_stops_a_walk_at_three_pages() {
    let h = Harness::start().await;
    h.fake.page("ka10017", &[("updown_tp", "1")], None, limit_rows(&[("005930", "삼성전자", "+1", "+30.00", "1")]), Some("P2"));
    h.fake.page("ka10017", &[("updown_tp", "1")], Some("P2"), limit_rows(&[("000660", "SK하이닉스", "+1", "+30.00", "1")]), Some("P3"));
    h.fake.page("ka10017", &[("updown_tp", "1")], Some("P3"), limit_rows(&[("035420", "NAVER", "+1", "+30.00", "1")]), Some("P4"));
    h.fake.reply("ka10017", &[("updown_tp", "4")], limit_rows(&[]));
    h.fake.reply("ka10016", &[("ntl_tp", "1")], extreme_rows(&[]));
    h.fake.reply("ka10016", &[("ntl_tp", "2")], extreme_rows(&[]));
    h.fake.reply("ka10023", &[("mrkt_tp", "000")], surge_rows(&[]));
    h.fake.reply("ka10054", &[("mrkt_tp", "000")], vi_rows(&[]));
    let body = h.ok("/api/market-overview/featured").await;
    assert_eq!(body["limitUp"]["status"], "ok");
    assert_eq!(body["limitUp"]["value"]["total"], 3);
    assert_eq!(body["limitUp"]["value"]["truncated"], true);
    assert!(h.fake.sent_to("ka10017").iter().all(|call| call.next_key.as_deref() != Some("P4")));
}

#[tokio::test]
async fn featured_isolates_a_ka10016_failure_and_retries_only_the_failed_lists_while_healthy_ones_stay_cached() {
    let h = Harness::start().await;
    script_featured(&h.fake);
    let refused = json!({"return_code": 2, "return_msg": "[1511:필수]"});
    h.fake.reply("ka10016", &[("ntl_tp", "1")], refused.clone());
    h.fake.reply("ka10016", &[("ntl_tp", "2")], refused);

    let (status, body) = h.get("/api/market-overview/featured").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["source"], "kiwoom");
    assert_eq!(body["receivedAt"], at(10, 0, 0).unix());
    assert_eq!(body["limitUp"]["status"], "ok");
    assert_eq!(body["limitUp"]["value"]["total"], 3);
    assert_eq!(body["limitUp"]["value"]["truncated"], false);
    assert_eq!(body["limitDown"]["status"], "ok");
    assert_eq!(body["limitDown"]["value"]["total"], 1);
    assert_eq!(body["volumeSurge"]["status"], "ok");
    assert_eq!(body["volumeSurge"]["value"]["total"], 2);
    assert_eq!(body["vi"]["status"], "ok");
    assert_eq!(body["vi"]["value"]["total"], 2);
    assert_eq!(body["newHigh"]["status"], "failed");
    assert!(body["newHigh"]["error"]["code"].is_string(), "{body}");
    assert_eq!(body["newLow"]["status"], "failed");
    assert!(body["newLow"]["error"]["code"].is_string(), "{body}");

    let before_retry = (
        h.fake.sent_to("ka10017").len(),
        h.fake.sent_to("ka10023").len(),
        h.fake.sent_to("ka10054").len(),
        h.fake.sent_to("ka10016").len(),
    );
    assert_eq!(before_retry, (3, 1, 1, 2));

    h.clock.jump(10);
    h.fake.reply("ka10016", &[("ntl_tp", "1")], extreme_rows(&[("005930", "삼성전자", "+71,200", "+1.25")]));
    h.fake.reply("ka10016", &[("ntl_tp", "2")], extreme_rows(&[]));

    let retried = h.ok("/api/market-overview/featured").await;
    assert_eq!(retried["newHigh"]["status"], "ok");
    assert_eq!(retried["newHigh"]["value"]["total"], 1);
    assert_eq!(retried["newLow"]["status"], "ok");
    assert_eq!(retried["newLow"]["value"]["total"], 0);
    assert_eq!(retried["receivedAt"], at(10, 0, 10).unix());
    assert_eq!(h.fake.sent_to("ka10017").len(), 3, "성공한 상한가·하한가 목록은 60초 캐시에서 답한다");
    assert_eq!(h.fake.sent_to("ka10023").len(), 1, "성공한 거래량 급증 목록은 60초 캐시에서 답한다");
    assert_eq!(h.fake.sent_to("ka10054").len(), 1, "성공한 VI 목록은 60초 캐시에서 답한다");
    assert_eq!(h.fake.sent_to("ka10016").len(), 4, "실패한 신고가·신저가만 다시 부른다");
}

#[tokio::test]
async fn featured_marks_a_list_truncated_only_when_stopped_at_the_three_page_limit_with_more_pages() {
    let h = Harness::start().await;
    h.fake.page("ka10017", &[("updown_tp", "1")], None, limit_rows(&[("005930", "삼성전자", "+1", "+30.00", "1")]), Some("P2"));
    h.fake.page("ka10017", &[("updown_tp", "1")], Some("P2"), limit_rows(&[("000660", "SK하이닉스", "+1", "+30.00", "1")]), Some("P3"));
    h.fake.page("ka10017", &[("updown_tp", "1")], Some("P3"), limit_rows(&[("035420", "NAVER", "+1", "+30.00", "1")]), Some("P4"));
    h.fake.page("ka10017", &[("updown_tp", "4")], None, limit_rows(&[("247540", "에코프로비엠", "-1", "-30.00", "1")]), Some("D2"));
    h.fake.page("ka10017", &[("updown_tp", "4")], Some("D2"), limit_rows(&[("086520", "에코프로", "-1", "-30.00", "1")]), Some("D3"));
    h.fake.page("ka10017", &[("updown_tp", "4")], Some("D3"), limit_rows(&[("005380", "현대차", "-1", "-30.00", "1")]), None);
    h.fake.reply("ka10016", &[("ntl_tp", "1")], extreme_rows(&[]));
    h.fake.reply("ka10016", &[("ntl_tp", "2")], extreme_rows(&[]));
    h.fake.reply("ka10023", &[("mrkt_tp", "000")], surge_rows(&[]));
    h.fake.reply("ka10054", &[("mrkt_tp", "000")], vi_rows(&[]));
    let body = h.ok("/api/market-overview/featured").await;
    assert_eq!(body["limitUp"]["status"], "ok");
    assert_eq!(body["limitUp"]["value"]["total"], 3);
    assert_eq!(body["limitUp"]["value"]["truncated"], true);
    assert_eq!(body["limitDown"]["status"], "ok");
    assert_eq!(body["limitDown"]["value"]["total"], 3);
    assert_eq!(body["limitDown"]["value"]["truncated"], false, "3쪽에서 끝났어도 다음 키가 없으면 잘리지 않았다");
    assert!(h.fake.sent_to("ka10017").iter().all(|call| call.next_key.as_deref() != Some("P4")));
}

#[tokio::test]
async fn featured_and_net_leaders_report_a_kiwoom_failure_as_a_market_overview_error() {
    let h = Harness::start().await;
    let (status, body) = h.get("/api/market-overview/featured").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["receivedAt"], Value::Null, "{body}");
    for key in ["limitUp", "limitDown", "newHigh", "newLow", "volumeSurge", "vi"] {
        assert_eq!(body[key]["status"], "failed", "{key}: {body}");
        assert_eq!(body[key]["error"]["code"], "kiwoom_unavailable", "{key}: {body}");
    }
    let (status, body) = h.get("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!(status, 503, "{body}");
}
