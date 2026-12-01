mod common;

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use broker_gw::*;
use common::scripted::*;
use common::*;
use contract::Broker;
use contract::envelope::BrokerKey;
use contract::gateway::{AccountBalance, AccountUpdate, BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayCall, GatewayErrorCode, GatewayEvent, GatewayOutcome, GatewayReply, GatewayRequest, Holding, OpenOrder, OrderNo, OrderPrice, OrderSide, RequestId};
use contract::SymbolCode;
use futures_util::future::BoxFuture;
use server::kis::transport::{HttpRequest as KisRequest, HttpResponse as KisResponse, Transport as KisTransport};
use server::kiwoom::transport::{HttpRequest as KiwoomRequest, HttpResponse as KiwoomResponse, Transport as KiwoomTransport, TransportError};
use tokio::time::Instant;

const RATE_LIMITED: &str = include_str!("../../server/tests/fixtures/kiwoom/err_1700.json");
const TOKEN_INVALID: &str = include_str!("../../server/tests/fixtures/kiwoom/err_8005.json");
const ACCOUNT: &str = "1234567890";

#[derive(Debug, Clone)]
struct KiwoomSent {
    api: String,
    token: Option<String>,
    cont: Option<String>,
    body: String,
    at: Instant,
}

type Reply = (u16, Option<String>, String);

#[derive(Default)]
struct SyntheticKiwoom {
    sent: Mutex<Vec<KiwoomSent>>,
    queued: Mutex<HashMap<String, VecDeque<Reply>>>,
}

fn ok(body: serde_json::Value) -> String {
    let mut body = body;
    body["return_code"] = 0.into();
    body["return_msg"] = "정상적으로 처리되었습니다".into();
    body.to_string()
}

impl SyntheticKiwoom {
    fn queue(&self, api: &str, reply: Reply) {
        self.queued.lock().unwrap().entry(api.to_owned()).or_default().push_back(reply);
    }

    fn sent(&self, api: &str) -> Vec<KiwoomSent> {
        self.sent.lock().unwrap().iter().filter(|sent| sent.api == api).cloned().collect()
    }

    fn default_reply(api: &str) -> Reply {
        match api {
            "au10001" => (200, None, ok(serde_json::json!({ "token": "SYNTH-KIWOOM-TOKEN", "expires_dt": "20991231235959", "token_type": "bearer" }))),
            "ka00001" => (200, None, ok(serde_json::json!({ "acctNo": ACCOUNT }))),
            "kt00018" => (200, None, ok(serde_json::json!({ "tot_pur_amt": "000000001000000", "tot_evlt_amt": "000000001200000", "tot_evlt_pl": "000000000200000", "acnt_evlt_remn_indv_tot": [] }))),
            "ka10075" => (200, None, ok(serde_json::json!({ "oso": [] }))),
            _ => (500, None, "{}".to_owned()),
        }
    }
}

impl KiwoomTransport for SyntheticKiwoom {
    fn send(&self, req: KiwoomRequest) -> BoxFuture<'static, Result<KiwoomResponse, TransportError>> {
        let api = req.api_id.as_str().to_owned();
        self.sent.lock().unwrap().push(KiwoomSent { api: api.clone(), token: req.token.as_ref().map(|t| t.expose().clone()), cont: req.cont.as_ref().map(|c| c.as_str().to_owned()), body: req.body.expose().clone(), at: Instant::now() });
        let (status, next_key, body) = self.queued.lock().unwrap().get_mut(&api).and_then(VecDeque::pop_front).unwrap_or_else(|| Self::default_reply(&api));
        Box::pin(async move { Ok(KiwoomResponse { status, next_key, body }) })
    }
}

#[derive(Debug, Clone)]
struct KisSent {
    path: String,
    headers: HashMap<String, String>,
    query: Vec<(String, String)>,
}

#[derive(Default)]
struct SyntheticKis {
    sent: Mutex<Vec<KisSent>>,
    queued: Mutex<VecDeque<(u16, Option<String>, String)>>,
}

impl KisTransport for SyntheticKis {
    fn send(&self, req: KisRequest) -> BoxFuture<'static, Result<KisResponse, TransportError>> {
        let headers = req.headers.iter().map(|(name, value)| ((*name).to_owned(), value.expose().clone())).collect();
        self.sent.lock().unwrap().push(KisSent { path: req.path.to_owned(), headers, query: req.query.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect() });
        let reply = if req.path == KIS_TOKEN_PATH {
            (200, None, serde_json::json!({ "access_token": "SYNTH-KIS-TOKEN", "access_token_token_expired": "2099-12-31 23:59:59", "token_type": "Bearer", "expires_in": 86400 }).to_string())
        } else {
            self.queued.lock().unwrap().pop_front().unwrap_or((500, None, "{}".to_owned()))
        };
        Box::pin(async move { Ok(KisResponse { status: reply.0, tr_cont: reply.1, body: reply.2 }) })
    }
}

struct Desk {
    cell: Mutex<Cell<MemoryLeases>>,
    kiwoom: Arc<SyntheticKiwoom>,
    kis: Arc<SyntheticKis>,
    transports: Transports,
    socket: Arc<dyn AccountSocket>,
    start: Instant,
}

impl Desk {
    fn new(socket: Arc<dyn AccountSocket>) -> Desk {
        let kiwoom = Arc::new(SyntheticKiwoom::default());
        let kis = Arc::new(SyntheticKis::default());
        let transports = Transports { kiwoom: kiwoom.clone(), kis: kis.clone() };
        Desk { cell: cell_with(MemoryLeases::default(), CELL), kiwoom, kis, transports, socket, start: Instant::now() }
    }

    fn now(&self) -> i64 {
        NOW_MS + i64::try_from(self.start.elapsed().as_millis()).unwrap()
    }

    async fn connect(&self, ctx: &TenantCtx, keys: Vec<BrokerKey>) {
        connect(&self.cell, &self.transports, ctx, bundle(keys), self.now()).await.unwrap();
    }

    async fn call(&self, ctx: &TenantCtx, call: GatewayCall) -> Result<GatewayReply, contract::gateway::GatewayError> {
        let now = || self.now();
        match handle(&self.cell, &self.transports, &self.socket, ctx, GatewayRequest { id: RequestId(1), call }, &now).await.outcome {
            GatewayOutcome::Ok { reply } => Ok(reply),
            GatewayOutcome::Err { error } => Err(error),
        }
    }
}

fn kiwoom_target(account: &str) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(account).unwrap() }
}

fn kis_target(account: &str) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse(account).unwrap() }
}

fn symbol(code: &str) -> SymbolCode {
    SymbolCode::parse(code).unwrap()
}

#[tokio::test(start_paused = true)]
async fn kiwoom_balance_holdings_and_open_orders_come_from_the_account_trs_with_the_issued_token() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    assert_eq!(desk.kiwoom.sent("au10001")[0].body, r#"{"appkey":"SYNTH-APPKEY-kw","grant_type":"client_credentials","secretkey":"SYNTH-SECRET-kw"}"#);
    assert_eq!(desk.cell.lock().unwrap().actor(&a).unwrap().token_expires_at(&key(Broker::Kiwoom, "kw").fingerprint()), Some(4_102_412_399));

    let target = kiwoom_target(ACCOUNT);
    assert_eq!(desk.call(&a, GatewayCall::Balance { target: target.clone() }).await.unwrap(), GatewayReply::Balance { balance: AccountBalance { purchase_won: 1_000_000, evaluation_won: 1_200_000, profit_won: 200_000 } });

    let row = |code: &str, qty: &str, credit: &str| serde_json::json!({ "stk_cd": code, "stk_nm": "x", "evltv_prft": "-000000000005000", "prft_rt": "-1.00", "pur_pric": "000000000070000", "rmnd_qty": qty, "trde_able_qty": qty, "cur_prc": "-000000000069500", "crd_tp": credit });
    desk.kiwoom.queue("kt00018", (200, Some("page-2".to_owned()), ok(serde_json::json!({ "tot_pur_amt": "0", "tot_evlt_amt": "0", "tot_evlt_pl": "0", "acnt_evlt_remn_indv_tot": [row("A005930", "000000000000010", "00"), row("A000660", "000000000000000", "00")] }))));
    desk.kiwoom.queue("kt00018", (200, None, ok(serde_json::json!({ "acnt_evlt_remn_indv_tot": [row("A035420", "000000000000003", "03")] }))));
    let holdings = desk.call(&a, GatewayCall::Holdings { target: target.clone() }).await.unwrap();
    let holding = |code: &str, quantity: u64, credit: bool| Holding { symbol: symbol(code), quantity, sellable_quantity: quantity, average_price: 70_000, current_price: 69_500, evaluation_won: 69_500 * i64::try_from(quantity).unwrap(), profit_won: -5_000, credit };
    assert_eq!(holdings, GatewayReply::Holdings { items: vec![holding("005930", 10, false), holding("035420", 3, true)] });
    let pages = desk.kiwoom.sent("kt00018");
    assert_eq!((pages[1].cont.as_deref(), pages[2].cont.as_deref()), (None, Some("page-2")));

    desk.kiwoom.queue("ka10075", (200, None, ok(serde_json::json!({ "oso": [{ "acnt_no": ACCOUNT, "ord_no": "0000123", "stk_cd": "005930", "ord_qty": "10", "ord_pric": "70100", "oso_qty": "4", "io_tp_nm": "+매수", "trde_tp": "보통", "tm": "093015" }, { "acnt_no": ACCOUNT, "ord_no": "0000124", "stk_cd": "000660", "ord_qty": "2", "ord_pric": "0", "oso_qty": "2", "io_tp_nm": "-매도", "trde_tp": "시장가", "tm": "100000" }] }))));
    let open = desk.call(&a, GatewayCall::OpenOrders { target: target.clone() }).await.unwrap();
    let at = |hhmmss: &str| clock_ms_on_day_of(hhmmss, NOW_MS).unwrap();
    assert_eq!(open, GatewayReply::OpenOrders { items: vec![
        OpenOrder { order_no: OrderNo::parse("0000123").unwrap(), symbol: symbol("005930"), side: OrderSide::Buy, price: OrderPrice::Limit { price: 70_100 }, quantity: 10, remaining_quantity: 4, placed_at_ms: at("093015") },
        OpenOrder { order_no: OrderNo::parse("0000124").unwrap(), symbol: symbol("000660"), side: OrderSide::Sell, price: OrderPrice::Market, quantity: 2, remaining_quantity: 2, placed_at_ms: at("100000") },
    ] });
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 1);
    assert!(desk.kiwoom.sent.lock().unwrap().iter().filter(|sent| sent.api != "au10001").all(|sent| sent.token.as_deref() == Some("SYNTH-KIWOOM-TOKEN")));
}

#[test]
fn an_order_time_lands_on_the_kst_day_of_now() {
    let ms = clock_ms_on_day_of("093015", NOW_MS).unwrap();
    assert_eq!((ms + 9 * 3_600_000).rem_euclid(86_400_000), (9 * 3600 + 30 * 60 + 15) * 1000);
    assert!((ms - NOW_MS).abs() < 86_400_000);
    for bad in ["", "9301", "246000", "12a000"] {
        assert!(clock_ms_on_day_of(bad, NOW_MS).is_err(), "{bad}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_account_the_key_does_not_hold_is_unknown_and_is_not_asked_twice() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    for _ in 0..2 {
        assert_eq!(desk.call(&a, GatewayCall::Balance { target: kiwoom_target("9999999999") }).await.unwrap_err().code, GatewayErrorCode::UnknownBrokerAccount);
    }
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 1);
    assert!(desk.kiwoom.sent("kt00018").is_empty());
    assert!(desk.call(&a, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.is_ok());
    assert_eq!(desk.call(&a, GatewayCall::Balance { target: kis_target(ACCOUNT) }).await.unwrap_err().code, GatewayErrorCode::UnknownBrokerAccount);
    assert_eq!(desk.call(&tenant(2, CELL), GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap_err().code, GatewayErrorCode::NotConnected);
}

#[tokio::test(start_paused = true)]
async fn kis_queries_carry_the_app_headers_and_follow_continuation() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    let summary = serde_json::json!([{ "pchs_amt_smtl_amt": "300000", "evlu_amt_smtl_amt": "310000", "evlu_pfls_smtl_amt": "10000" }]);
    let row = |code: &str, loan: &str| serde_json::json!({ "pdno": code, "prdt_name": "x", "hldg_qty": "2", "ord_psbl_qty": "1", "pchs_avg_pric": "150000.0000", "prpr": "155000", "evlu_pfls_amt": "10000", "evlu_pfls_rt": "3.33", "loan_amt": loan });
    let ok = |body: serde_json::Value| { let mut body = body; body["rt_cd"] = "0".into(); body["msg_cd"] = "KIOK0000".into(); body.to_string() };
    desk.kis.queued.lock().unwrap().extend([
        (200, Some("M".to_owned()), ok(serde_json::json!({ "output1": [row("005930", "0")], "output2": summary, "ctx_area_fk100": "FK1", "ctx_area_nk100": "NK1" }))),
        (200, Some("D".to_owned()), ok(serde_json::json!({ "output1": [row("000660", "1000000")], "output2": summary, "ctx_area_fk100": "FK2", "ctx_area_nk100": "NK2" }))),
    ]);
    let holdings = desk.call(&a, GatewayCall::Holdings { target: kis_target("12345678-01") }).await.unwrap();
    let holding = |code: &str, credit: bool| Holding { symbol: symbol(code), quantity: 2, sellable_quantity: 1, average_price: 150_000, current_price: 155_000, evaluation_won: 310_000, profit_won: 10_000, credit };
    assert_eq!(holdings, GatewayReply::Holdings { items: vec![holding("005930", false), holding("000660", true)] });

    let sent: Vec<KisSent> = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.path != KIS_TOKEN_PATH).cloned().collect();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].path, "/uapi/domestic-stock/v1/trading/inquire-balance");
    let header = |index: usize, name: &str| sent[index].headers.get(name).cloned().unwrap_or_default();
    assert_eq!((header(0, "appkey"), header(0, "appsecret"), header(0, "authorization"), header(0, "tr_id"), header(0, "custtype"), header(0, "tr_cont")), ("SYNTH-APPKEY-ks".into(), "SYNTH-SECRET-ks".into(), "Bearer SYNTH-KIS-TOKEN".into(), "TTTC8434R".into(), "P".into(), String::new()));
    assert_eq!(header(1, "tr_cont"), "N");
    let query = |index: usize, name: &str| sent[index].query.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap_or_default();
    assert_eq!((query(0, "CANO"), query(0, "ACNT_PRDT_CD"), query(0, "CTX_AREA_FK100")), ("12345678".into(), "01".into(), String::new()));
    assert_eq!((query(1, "CTX_AREA_FK100"), query(1, "CTX_AREA_NK100")), ("FK1".into(), "NK1".into()));

    desk.kis.queued.lock().unwrap().push_back((200, None, ok(serde_json::json!({ "output": [{ "odno": "0000099", "pdno": "005930", "ord_qty": "5", "ord_unpr": "71000", "ord_tmd": "101500", "psbl_qty": "5", "sll_buy_dvsn_cd": "02", "ord_dvsn_cd": "00" }] }))));
    let open = desk.call(&a, GatewayCall::OpenOrders { target: kis_target("1234567801") }).await.unwrap();
    assert_eq!(open, GatewayReply::OpenOrders { items: vec![OpenOrder { order_no: OrderNo::parse("0000099").unwrap(), symbol: symbol("005930"), side: OrderSide::Buy, price: OrderPrice::Limit { price: 71_000 }, quantity: 5, remaining_quantity: 5, placed_at_ms: clock_ms_on_day_of("101500", NOW_MS).unwrap() }] });
    assert_eq!(desk.call(&a, GatewayCall::Balance { target: kis_target("123") }).await.unwrap_err().code, GatewayErrorCode::UnknownBrokerAccount);
}

#[tokio::test(start_paused = true)]
async fn the_sixth_send_in_a_second_waits_for_the_window_and_another_tenant_does_not() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let (a, b) = (tenant(1, CELL), tenant(2, CELL));
    desk.connect(&a, vec![key(Broker::Kiwoom, "a")]).await;
    desk.connect(&b, vec![key(Broker::Kiwoom, "b")]).await;
    let target = kiwoom_target(ACCOUNT);
    desk.call(&a, GatewayCall::Balance { target: target.clone() }).await.unwrap();
    desk.call(&b, GatewayCall::Balance { target: target.clone() }).await.unwrap();
    tokio::time::advance(std::time::Duration::from_secs(2)).await;
    let start = Instant::now();
    let a_burst = async {
        for _ in 0..6 {
            desk.call(&a, GatewayCall::Balance { target: target.clone() }).await.unwrap();
        }
    };
    let b_single = async {
        tokio::task::yield_now().await;
        desk.call(&b, GatewayCall::Balance { target: target.clone() }).await.unwrap();
    };
    tokio::join!(a_burst, b_single);
    let sends: Vec<_> = desk.kiwoom.sent("kt00018").into_iter().filter(|sent| sent.at >= start).collect();
    let a_sends: Vec<_> = sends.iter().filter(|sent| sent.token.is_some()).map(|sent| sent.at - start).collect();
    assert_eq!(a_sends.len(), 7);
    let late: Vec<_> = a_sends.iter().filter(|elapsed| elapsed.as_millis() >= u128::try_from(SEND_WINDOW_MS + WINDOW_MARGIN_MS).unwrap()).collect();
    assert_eq!(late.len(), 1);
    assert!(a_sends.iter().filter(|elapsed| elapsed.as_millis() == 0).count() == 6);
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_reply_is_held_until_the_window_clears_and_three_end_in_rate_limited() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let target = kiwoom_target(ACCOUNT);
    desk.call(&a, GatewayCall::Balance { target: target.clone() }).await.unwrap();
    tokio::time::advance(std::time::Duration::from_secs(2)).await;
    desk.kiwoom.queue("kt00018", (429, None, RATE_LIMITED.to_owned()));
    let start = Instant::now();
    assert!(desk.call(&a, GatewayCall::Balance { target: target.clone() }).await.is_ok());
    let resent: Vec<_> = desk.kiwoom.sent("kt00018").into_iter().filter(|sent| sent.at >= start).map(|sent| (sent.at - start).as_millis()).collect();
    assert_eq!(resent.len(), 2);
    assert!(resent[1] >= u128::try_from(SEND_WINDOW_MS + WINDOW_MARGIN_MS).unwrap(), "{resent:?}");

    tokio::time::advance(std::time::Duration::from_secs(5)).await;
    for _ in 0..3 {
        desk.kiwoom.queue("kt00018", (429, None, RATE_LIMITED.to_owned()));
    }
    let error = desk.call(&a, GatewayCall::Balance { target }).await.unwrap_err();
    assert_eq!(error.code, GatewayErrorCode::RateLimited);
}

#[tokio::test(start_paused = true)]
async fn a_window_that_would_take_too_long_answers_rate_limited_with_the_time_it_frees() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    let kw = key(Broker::Kiwoom, "kw");
    desk.connect(&a, vec![kw.clone()]).await;
    let now = desk.now();
    {
        let mut cell = desk.cell.lock().unwrap();
        let limits = cell.actor_mut(&a).unwrap().limits_mut(&kw.fingerprint()).unwrap();
        limits.try_send("ka00001", Priority::Screen, now + 4_000).unwrap();
        limits.rate_limited("ka00001", now + 4_000);
    }
    let error = desk.call(&a, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap_err();
    assert_eq!(error.code, GatewayErrorCode::RateLimited);
    assert!(error.retry_at_ms.unwrap() > now + MAX_WINDOW_WAIT_MS);
    assert!(desk.kiwoom.sent("ka00001").is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_invalid_token_answer_asks_for_manual_reconnection() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", (200, None, TOKEN_INVALID.to_owned()));
    let error = desk.call(&a, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap_err();
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::TokenInvalid, true));
}

#[tokio::test(start_paused = true)]
async fn token_issuance_failures_are_classified_and_leave_no_actor() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    desk.kiwoom.queue("au10001", (200, None, TOKEN_INVALID.to_owned()));
    let failed = connect(&desk.cell, &desk.transports, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "kw")]), desk.now()).await;
    assert!(matches!(failed, Err(ConnectError::Broker(GatewayErrorCode::AuthUncertain | GatewayErrorCode::TokenInvalid))), "{failed:?}");
    assert!(desk.cell.lock().unwrap().is_empty());
    desk.connect(&tenant(1, CELL), vec![key(Broker::Kis, "ks")]).await;
    assert_eq!(desk.cell.lock().unwrap().actor(&tenant(1, CELL)).unwrap().token_expires_at(&key(Broker::Kis, "ks").fingerprint()), Some(4_102_412_399));
}

fn real(kind: &str, account: &str, order: &str, quantity: &str) -> String {
    serde_json::json!({ "trnm": "REAL", "data": [{ "type": kind, "name": "주문체결", "item": "", "values": { "9201": account, "9203": order, "913": "체결", "915": quantity, "911": quantity } }] }).to_string()
}

async fn next_event(events: &mut tokio::sync::broadcast::Receiver<GatewayEvent>) -> GatewayEvent {
    tokio::time::timeout(std::time::Duration::from_secs(30), events.recv()).await.unwrap().unwrap()
}

#[tokio::test(start_paused = true)]
async fn account_realtime_logs_in_registers_00_and_04_and_forwards_only_this_accounts_events() {
    let socket = Arc::new(ScriptedSocket::default());
    let desk = Desk::new(Arc::new(SharedSocket(socket.clone())));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&a).unwrap();
    let mut peer = socket.prepare();
    let target = kiwoom_target(ACCOUNT);
    assert_eq!(desk.call(&a, GatewayCall::WatchAccount { target: target.clone() }).await.unwrap(), GatewayReply::Done);
    assert_eq!(desk.call(&a, GatewayCall::WatchAccount { target: target.clone() }).await.unwrap(), GatewayReply::Done);

    let login: serde_json::Value = serde_json::from_str(&peer.sent.recv().await.unwrap()).unwrap();
    assert_eq!(login, serde_json::json!({ "trnm": "LOGIN", "token": "SYNTH-KIWOOM-TOKEN" }));
    peer.push.send(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    let reg: serde_json::Value = serde_json::from_str(&peer.sent.recv().await.unwrap()).unwrap();
    assert_eq!(reg["data"], serde_json::json!([{ "item": [""], "type": ["00", "04"] }]));
    peer.push.send(r#"{"trnm":"REG","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Connected });

    peer.push.send(real("00", "9999999999", "0000777", "3")).unwrap();
    peer.push.send(real("00", ACCOUNT, "0000123", "5")).unwrap();
    peer.push.send(r#"{"trnm":"PING"}"#.to_owned()).unwrap();
    peer.push.send(real("04", ACCOUNT, "", "")).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Account { target: target.clone(), update: AccountUpdate::OrderChanged { order_no: Some(OrderNo::parse("0000123").unwrap()), filled_quantity: Some(5) } });
    assert_eq!(peer.sent.recv().await.unwrap(), r#"{"trnm":"PING"}"#);
    assert_eq!(next_event(&mut events).await, GatewayEvent::Account { target: target.clone(), update: AccountUpdate::BalanceChanged });

    let mut second = socket.prepare();
    drop(peer);
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Reconnecting });
    assert!(second.sent.recv().await.unwrap().contains("LOGIN"));
    assert_eq!(*socket.connects.lock().unwrap(), 2);

    assert_eq!(desk.call(&a, GatewayCall::UnwatchAccount { target: target.clone() }).await.unwrap(), GatewayReply::Done);
    assert!(second.sent.recv().await.is_none());
    assert_eq!(desk.cell.lock().unwrap().actor(&a).unwrap().watch_count(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_refused_realtime_login_stops_with_auth_blocked_and_revoking_ends_the_watch() {
    let socket = Arc::new(ScriptedSocket::default());
    let desk = Desk::new(Arc::new(SharedSocket(socket.clone())));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&a).unwrap();
    let mut peer = socket.prepare();
    desk.call(&a, GatewayCall::WatchAccount { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"LOGIN","return_code":1,"return_msg":"[8005:Token이 유효하지 않습니다]"}"#.to_owned()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::AuthBlocked });
    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    assert_eq!(*socket.connects.lock().unwrap(), 1);

    let mut again = socket.prepare();
    desk.call(&a, GatewayCall::WatchAccount { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    assert!(tokio::time::timeout(std::time::Duration::from_secs(30), again.sent.recv()).await.expect("다시 감시하면 새로 로그인한다").unwrap().contains("LOGIN"));
    assert!(desk.cell.lock().unwrap().revoke(a.account()));
    assert!(again.sent.recv().await.is_none());
}

#[tokio::test(start_paused = true)]
async fn kis_account_realtime_is_not_built_yet() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    assert_eq!(desk.call(&a, GatewayCall::WatchAccount { target: kis_target(ACCOUNT) }).await.unwrap_err().code, GatewayErrorCode::Unsupported);
}

#[tokio::test(start_paused = true)]
async fn an_unreadable_credit_row_is_skipped_but_an_unreadable_cash_row_fails() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let target = kiwoom_target(ACCOUNT);
    let row = |code: &str, sellable: &str, credit: &str| serde_json::json!({ "stk_cd": code, "evltv_prft": "0", "pur_pric": "1000", "rmnd_qty": "1", "trde_able_qty": sellable, "cur_prc": "1000", "crd_tp": credit });
    desk.kiwoom.queue("kt00018", (200, None, ok(serde_json::json!({ "acnt_evlt_remn_indv_tot": [row("005930", "1", "00"), row("000660", "9", "03")] }))));
    let GatewayReply::Holdings { items } = desk.call(&a, GatewayCall::Holdings { target: target.clone() }).await.unwrap() else { panic!() };
    assert_eq!(items.iter().map(|h| h.symbol.as_str().to_owned()).collect::<Vec<_>>(), vec!["005930"]);
    desk.kiwoom.queue("kt00018", (200, None, ok(serde_json::json!({ "acnt_evlt_remn_indv_tot": [row("005930", "9", "00")] }))));
    assert_eq!(desk.call(&a, GatewayCall::Holdings { target }).await.unwrap_err().code, GatewayErrorCode::BrokerUnavailable);
}

#[tokio::test(start_paused = true)]
async fn a_key_that_fails_to_answer_does_not_hide_the_next_key() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "first"), key(Broker::Kiwoom, "second")]).await;
    desk.kiwoom.queue("ka00001", (200, None, TOKEN_INVALID.to_owned()));
    assert!(desk.call(&a, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.is_ok());
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 2);
    desk.kiwoom.queue("ka00001", (200, None, TOKEN_INVALID.to_owned()));
    let other = Desk::new(Arc::new(NoAccountSocket));
    other.connect(&a, vec![key(Broker::Kiwoom, "only")]).await;
    other.kiwoom.queue("ka00001", (200, None, TOKEN_INVALID.to_owned()));
    assert_eq!(other.call(&a, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap_err().code, GatewayErrorCode::TokenInvalid);
}

#[tokio::test(start_paused = true)]
async fn a_silent_account_socket_is_replaced_after_the_idle_timeout() {
    let socket = Arc::new(ScriptedSocket::default());
    let desk = Desk::new(Arc::new(SharedSocket(socket.clone())));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&a).unwrap();
    let mut peer = socket.prepare();
    desk.call(&a, GatewayCall::WatchAccount { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"REG","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Connected });
    let mut second = socket.prepare();
    tokio::time::sleep(IDLE_TIMEOUT).await;
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Reconnecting });
    assert!(second.sent.recv().await.unwrap().contains("LOGIN"));
}
