mod common;

use std::sync::Arc;

use broker_gw::*;
use common::scripted::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::gateway::{AccountBalance, AccountUpdate, BrokerSessionState, GatewayCall, GatewayErrorCode, GatewayEvent, GatewayReply, Holding, OpenOrder, OrderNo, OrderPrice, OrderSide};
use tokio::time::Instant;

const RATE_LIMITED: &str = include_str!("../../server/tests/fixtures/kiwoom/err_1700.json");
const TOKEN_INVALID: &str = include_str!("../../server/tests/fixtures/kiwoom/err_8005.json");
const ACCOUNT: &str = "1234567890";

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
    assert!(matches!(failed, Err(ConnectError::Broker { code: GatewayErrorCode::AuthUncertain | GatewayErrorCode::TokenInvalid, refusal: None })), "{failed:?}");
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
async fn kis_account_realtime_needs_an_hts_id() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    assert_eq!(desk.call(&a, GatewayCall::WatchAccount { target: kis_target(ACCOUNT) }).await.unwrap_err().code, GatewayErrorCode::InvalidKeys);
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

fn sealed_notice(key: &str, iv: &str, account: &str, order: &str, quantity: &str) -> String {
    use base64::Engine;
    use cbc::cipher::block_padding::Pkcs7;
    use cbc::cipher::{BlockEncryptMut, KeyIvInit};
    let mut fields = vec![String::new(); 20];
    fields[1] = account.to_owned();
    fields[2] = order.to_owned();
    fields[9] = quantity.to_owned();
    fields[13] = "2".to_owned();
    let encrypted = cbc::Encryptor::<aes::Aes256>::new_from_slices(key.as_bytes(), iv.as_bytes()).unwrap().encrypt_padded_vec_mut::<Pkcs7>(fields.join("^").as_bytes());
    format!("1|H0STCNI0|001|{}", base64::engine::general_purpose::STANDARD.encode(encrypted))
}

#[tokio::test(start_paused = true)]
async fn kis_fill_notices_are_decrypted_and_forwarded_for_the_watched_account() {
    let socket = Arc::new(ScriptedSocket::default());
    let desk = Desk::new(Arc::new(SharedSocket(socket.clone())));
    let a = tenant(1, CELL);
    let with_hts = contract::envelope::BrokerKey { hts_id: Some("trader01".to_owned()), ..key(Broker::Kis, "ks") };
    desk.connect(&a, vec![with_hts]).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&a).unwrap();
    let mut peer = socket.prepare();
    let target = kis_target("1234567801");
    assert_eq!(desk.call(&a, GatewayCall::WatchAccount { target: target.clone() }).await.unwrap(), GatewayReply::Done);
    let approval = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.path == KIS_APPROVAL_PATH).cloned().collect::<Vec<_>>();
    assert_eq!(serde_json::from_str::<serde_json::Value>(approval[0].body.as_deref().unwrap()).unwrap(), serde_json::json!({ "grant_type": "client_credentials", "appkey": "SYNTH-APPKEY-ks", "secretkey": "SYNTH-SECRET-ks" }));

    let control: serde_json::Value = serde_json::from_str(&peer.sent.recv().await.unwrap()).unwrap();
    assert_eq!(control["header"]["approval_key"], "SYNTH-KIS-APPROVAL");
    assert_eq!(control["body"]["input"], serde_json::json!({ "tr_id": "H0STCNI0", "tr_key": "trader01" }));
    let (key_text, iv_text) = ("0123456789abcdef0123456789abcdef", "fedcba9876543210");
    peer.push.send(serde_json::json!({ "header": { "tr_id": "H0STCNI0", "tr_key": "trader01", "encrypt": "N" }, "body": { "rt_cd": "0", "msg_cd": "OPSP0000", "msg1": "SUBSCRIBE SUCCESS", "output": { "iv": iv_text, "key": key_text } } }).to_string()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kis, state: BrokerSessionState::Connected });

    peer.push.send(sealed_notice(key_text, iv_text, "9999999901", "0000001", "5")).unwrap();
    peer.push.send(sealed_notice(key_text, iv_text, "12345678", "0000700", "2")).unwrap();
    let ping = serde_json::json!({ "header": { "tr_id": "PINGPONG", "datetime": "20261201100000" } }).to_string();
    peer.push.send(ping.clone()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Account { target, update: AccountUpdate::OrderChanged { order_no: Some(OrderNo::parse("0000700").unwrap()), filled_quantity: Some(2) } });
    assert_eq!(peer.sent.recv().await.unwrap(), ping);
}

#[tokio::test(start_paused = true)]
async fn a_refused_kis_registration_stops_the_watch() {
    let socket = Arc::new(ScriptedSocket::default());
    let desk = Desk::new(Arc::new(SharedSocket(socket.clone())));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![contract::envelope::BrokerKey { hts_id: Some("trader01".to_owned()), ..key(Broker::Kis, "ks") }]).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&a).unwrap();
    let mut peer = socket.prepare();
    desk.call(&a, GatewayCall::WatchAccount { target: kis_target("1234567801") }).await.unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(serde_json::json!({ "header": { "tr_id": "H0STCNI0" }, "body": { "rt_cd": "1", "msg_cd": "OPSP8996", "msg1": "ALREADY IN USE appkey" } }).to_string()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Session { broker: Broker::Kis, state: BrokerSessionState::AuthBlocked });
}

#[tokio::test(start_paused = true)]
async fn accounts_lists_the_kiwoom_account_of_each_key_and_kis_accounts_given_with_the_key() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    let kis_with_account = contract::envelope::BrokerKey { account_no: Some(contract::gateway::BrokerAccountNo::parse("12345678-01").unwrap()), ..key(Broker::Kis, "한투") };
    desk.connect(&a, vec![key(Broker::Kiwoom, "키움"), kis_with_account, key(Broker::Kis, "계좌없음")]).await;
    let reply = desk.call(&a, GatewayCall::Accounts).await.unwrap();
    let GatewayReply::Accounts { items, order_switch } = reply else { panic!() };
    assert!(!order_switch);
    let listed: Vec<_> = items.iter().map(|item| (item.label.as_str(), item.target.broker, item.target.broker_account.as_str())).collect();
    assert_eq!(listed, vec![("키움", Broker::Kiwoom, ACCOUNT), ("한투", Broker::Kis, "12345678-01")]);
    desk.call(&a, GatewayCall::Accounts).await.unwrap();
    assert_eq!(desk.kiwoom.sent("ka00001").len(), 1);
    assert_eq!(desk.call(&tenant(2, CELL), GatewayCall::Accounts).await.unwrap_err().code, GatewayErrorCode::NotConnected);
}

#[tokio::test(start_paused = true)]
async fn one_unreadable_kiwoom_key_does_not_hide_the_other_accounts_and_a_claimed_kis_account_is_not_verified() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    let claimed = contract::envelope::BrokerKey { account_no: Some(contract::gateway::BrokerAccountNo::parse("12345678-01").unwrap()), ..key(Broker::Kis, "한투") };
    desk.connect(&a, vec![key(Broker::Kiwoom, "첫째"), key(Broker::Kiwoom, "둘째"), claimed]).await;
    desk.kiwoom.lost.lock().unwrap().insert("ka00001".to_owned(), 1);
    let GatewayReply::Accounts { items, .. } = desk.call(&a, GatewayCall::Accounts).await.unwrap() else { panic!() };
    let labels: Vec<_> = items.iter().map(|item| item.label.as_str()).collect();
    assert_eq!(labels, vec!["둘째", "한투"]);
    let cell = desk.cell.lock().unwrap();
    let actor = cell.actor(&a).unwrap();
    assert!(actor.verified_account(&contract::envelope::BrokerKeyFingerprint::of(Broker::Kis, &contract::secret::SecretText::new("SYNTH-APPKEY-한투".to_owned()))).is_none());
}

#[tokio::test(start_paused = true)]
async fn renaming_a_key_in_the_vault_changes_the_listed_label() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "옛이름")]).await;
    let renamed = contract::envelope::BrokerKey { label: "새이름".to_owned(), ..key(Broker::Kiwoom, "옛이름") };
    desk.connect(&a, vec![renamed]).await;
    let GatewayReply::Accounts { items, .. } = desk.call(&a, GatewayCall::Accounts).await.unwrap() else { panic!() };
    assert_eq!(items.iter().map(|item| item.label.as_str()).collect::<Vec<_>>(), vec!["새이름"]);
}

#[tokio::test(start_paused = true)]
async fn kiwoom_buying_power_picks_the_applied_margin_columns_and_fills_are_todays_executed_rows() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("kt00011", (200, None, ok(serde_json::json!({
        "stk_profa_rt": "30%", "profa_rt": "20.00", "aplc_rt": "30.00",
        "min_ord_alow_amt": "000000001000000", "min_ord_alowq": "14",
        "profa_20ord_alow_amt": "5", "profa_20ord_alowq": "5",
        "profa_30ord_alow_amt": "000000003000000", "profa_30ord_alowq": "42",
        "entr": "000000001500000", "uncla": "-100"
    }))));
    let reply = desk.call(&a, GatewayCall::BuyingPower { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), price: 71_000 }).await.unwrap();
    assert_eq!(reply, GatewayReply::BuyingPower { power: contract::gateway::BuyingPower {
        cash_won: 1_000_000, cash_quantity: 14, margin_won: Some(3_000_000), margin_quantity: Some(42), deposit_won: 1_500_000, unpaid_won: 0,
        stock_rate_centi: Some(3000), account_rate_centi: Some(2000), applied_rate_centi: Some(3000),
    } });
    let body: serde_json::Value = serde_json::from_str(&desk.kiwoom.sent("kt00011")[0].body).unwrap();
    assert_eq!((body["stk_cd"].as_str(), body["uv"].as_str()), (Some("005930"), Some("71000")));

    let row = |no: &str, qty: &str, time_field: &str, time: &str| serde_json::json!({ "ord_no": no, "stk_cd": "A005930", "trde_tp": "보통", "io_tp_nm": "현금매수", "cntr_qty": qty, "cntr_uv": "71000", time_field: time, "dmst_stex_tp": "KRX" });
    desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": [row("0000101", "3", "cnfm_tm", "09:15:30"), row("0000102", "0", "ord_tm", "091600"), row("0000103", "2", "ord_tm", "101500")] }))));
    let GatewayReply::Fills { items } = desk.call(&a, GatewayCall::Fills { target: kiwoom_target(ACCOUNT) }).await.unwrap() else { panic!() };
    assert_eq!(items.iter().map(|fill| (fill.order_no.as_str().to_owned(), fill.quantity)).collect::<Vec<_>>(), vec![("0000101".to_owned(), 3), ("0000103".to_owned(), 2)]);
    assert_eq!(items[0].filled_at_ms, clock_ms_on_day_of("091530", NOW_MS).unwrap());
    assert_eq!((items[0].side, items[0].venue, items[0].price), (OrderSide::Buy, contract::gateway::OrderVenue::Krx, 71_000));
    let body: serde_json::Value = serde_json::from_str(&desk.kiwoom.sent("kt00007")[0].body).unwrap();
    assert_eq!(body["ord_dt"].as_str(), Some(kst_day_text(NOW_MS).as_str()));
}

#[tokio::test(start_paused = true)]
async fn kis_buying_power_and_fills_send_their_trs_and_read_the_rows() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    let ok = |body: serde_json::Value| { let mut body = body; body["rt_cd"] = "0".into(); body["msg_cd"] = "KIOK0000".into(); body.to_string() };
    desk.kis.queued.lock().unwrap().extend([
        (200, None, ok(serde_json::json!({ "output": { "ord_psbl_cash": "2000000", "nrcvb_buy_amt": "1900000", "nrcvb_buy_qty": "26", "max_buy_amt": "4000000", "max_buy_qty": "56" } }))),
        (200, None, ok(serde_json::json!({ "output1": [
            { "odno": "0000201", "pdno": "005930", "sll_buy_dvsn_cd": "01", "tot_ccld_qty": "4", "avg_prvs": "71500", "ord_tmd": "093000", "excg_id_dvsn_Cd": "NXT" },
            { "odno": "0000202", "pdno": "005930", "sll_buy_dvsn_cd": "02", "tot_ccld_qty": "0", "avg_prvs": "0", "ord_tmd": "093100", "excg_id_dvsn_Cd": "KRX" }
        ], "ctx_area_fk100": "", "ctx_area_nk100": "" }))),
    ]);
    let reply = desk.call(&a, GatewayCall::BuyingPower { target: kis_target("12345678-01"), symbol: symbol("005930"), price: 71_000 }).await.unwrap();
    assert_eq!(reply, GatewayReply::BuyingPower { power: contract::gateway::BuyingPower {
        cash_won: 1_900_000, cash_quantity: 26, margin_won: Some(4_000_000), margin_quantity: Some(56), deposit_won: 2_000_000, unpaid_won: 0,
        stock_rate_centi: None, account_rate_centi: None, applied_rate_centi: None,
    } });
    let GatewayReply::Fills { items } = desk.call(&a, GatewayCall::Fills { target: kis_target("12345678-01") }).await.unwrap() else { panic!() };
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].side, items[0].venue, items[0].price, items[0].quantity), (OrderSide::Sell, contract::gateway::OrderVenue::Nxt, 71_500, 4));
    let sent: Vec<KisSent> = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.path != KIS_TOKEN_PATH).cloned().collect();
    let header = |index: usize| sent[index].headers.get("tr_id").cloned().unwrap_or_default();
    assert_eq!((header(0), header(1)), ("TTTC8908R".to_owned(), "TTTC0081R".to_owned()));
    let query = |index: usize, name: &str| sent[index].query.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap_or_default();
    assert_eq!((query(0, "PDNO"), query(0, "ORD_UNPR"), query(0, "ORD_DVSN")), ("005930".to_owned(), "71000".to_owned(), "01".to_owned()));
    let today = kst_day_text(NOW_MS);
    assert_eq!((query(1, "INQR_STRT_DT"), query(1, "INQR_END_DT")), (today.clone(), today));
}

#[tokio::test(start_paused = true)]
async fn kiwoom_fill_times_fall_back_and_unmatched_margin_rates_leave_the_margin_columns_empty() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("kt00011", (200, Some("Y".to_owned()), ok(serde_json::json!({ "aplc_rt": "45.00", "min_ord_alow_amt": "100", "min_ord_alowq": "1", "entr": "100", "uncla": "0" }))));
    let GatewayReply::BuyingPower { power } = desk.call(&a, GatewayCall::BuyingPower { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), price: 100 }).await.unwrap() else { panic!() };
    assert_eq!((power.margin_won, power.margin_quantity, power.applied_rate_centi), (None, None, Some(4500)));
    assert_eq!(desk.kiwoom.sent("kt00011").len(), 1);

    let row = |no: &str, cnfm: &str, ord: &str, venue: &str| serde_json::json!({ "ord_no": no, "stk_cd": "005930", "io_tp_nm": "현금매도", "cntr_qty": "1", "cntr_uv": "70000", "cnfm_tm": cnfm, "ord_tm": ord, "dmst_stex_tp": venue });
    desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": [row("0000301", "0915301234", "", "SOR"), row("0000302", "9", "10:01:02", "통합"), row("0000303", "", "110000", "2")] }))));
    let GatewayReply::Fills { items } = desk.call(&a, GatewayCall::Fills { target: kiwoom_target(ACCOUNT) }).await.unwrap() else { panic!() };
    let at = |hhmmss: &str| clock_ms_on_day_of(hhmmss, NOW_MS).unwrap();
    assert_eq!(items.iter().map(|fill| (fill.filled_at_ms, fill.venue, fill.side)).collect::<Vec<_>>(), vec![
        (at("091530"), contract::gateway::OrderVenue::Sor, OrderSide::Sell),
        (at("100102"), contract::gateway::OrderVenue::Sor, OrderSide::Sell),
        (at("110000"), contract::gateway::OrderVenue::Nxt, OrderSide::Sell),
    ]);
    desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": [row("0000304", "091530", "", "?")] }))));
    assert_eq!(desk.call(&a, GatewayCall::Fills { target: kiwoom_target(ACCOUNT) }).await.unwrap_err().code, GatewayErrorCode::BrokerUnavailable);
}

#[tokio::test(start_paused = true)]
async fn kis_fills_follow_continuation_and_buying_power_reads_one_page() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    let ok = |body: serde_json::Value| { let mut body = body; body["rt_cd"] = "0".into(); body["msg_cd"] = "KIOK0000".into(); body.to_string() };
    let row = |no: &str, venue: &str| serde_json::json!({ "odno": no, "pdno": "005930", "sll_buy_dvsn_cd": "02", "tot_ccld_qty": "1", "avg_prvs": "70000.0", "ord_tmd": "093000", "excg_id_dvsn_Cd": venue });
    desk.kis.queued.lock().unwrap().extend([
        (200, Some("M".to_owned()), ok(serde_json::json!({ "output": { "ord_psbl_cash": "1", "nrcvb_buy_amt": "1", "nrcvb_buy_qty": "0", "max_buy_amt": "1", "max_buy_qty": "0" } }))),
        (200, Some("M".to_owned()), ok(serde_json::json!({ "output1": [row("0000401", "KRX")], "ctx_area_fk100": "FK1", "ctx_area_nk100": "NK1" }))),
        (200, Some("D".to_owned()), ok(serde_json::json!({ "output1": [row("0000402", "")], "ctx_area_fk100": "FK2", "ctx_area_nk100": "NK2" }))),
    ]);
    desk.call(&a, GatewayCall::BuyingPower { target: kis_target("12345678-01"), symbol: symbol("005930"), price: 70_000 }).await.unwrap();
    let GatewayReply::Fills { items } = desk.call(&a, GatewayCall::Fills { target: kis_target("12345678-01") }).await.unwrap() else { panic!() };
    assert_eq!(items.iter().map(|fill| (fill.order_no.as_str().to_owned(), fill.venue)).collect::<Vec<_>>(), vec![("0000401".to_owned(), contract::gateway::OrderVenue::Krx), ("0000402".to_owned(), contract::gateway::OrderVenue::Sor)]);
    let sent: Vec<KisSent> = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.path != KIS_TOKEN_PATH).cloned().collect();
    let header = |index: usize| sent[index].headers.get("tr_id").cloned().unwrap_or_default();
    assert_eq!(sent.iter().enumerate().map(|(index, _)| header(index)).collect::<Vec<_>>(), vec!["TTTC8908R", "TTTC0081R", "TTTC0081R"]);
    let query = |index: usize, name: &str| sent[index].query.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap_or_default();
    assert_eq!((query(2, "CTX_AREA_FK100"), query(2, "CTX_AREA_NK100")), ("FK1".to_owned(), "NK1".to_owned()));
}

#[tokio::test(start_paused = true)]
async fn kiwoom_fills_over_a_range_ask_each_weekday_and_keep_days_with_fills() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let today = domain::KstTime::from_unix(NOW_MS / 1000).kst_date();
    let from = today.add_days(-6);
    let weekdays: Vec<domain::KstDate> = (0..7).map(|offset| from.add_days(offset)).filter(|day| !matches!(day.weekday(), domain::Weekday::Sat | domain::Weekday::Sun)).collect();
    let row = serde_json::json!({ "ord_no": "0000401", "stk_cd": "005930", "io_tp_nm": "현금매수", "cntr_qty": "2", "cntr_uv": "70000", "cnfm_tm": "100000", "dmst_stex_tp": "KRX" });
    desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": [row] }))));
    for _ in 1..weekdays.len() {
        desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": [] }))));
    }
    let call = |from: domain::KstDate, to: domain::KstDate| GatewayCall::FillsRange { target: kiwoom_target(ACCOUNT), from: from.yyyymmdd(), to: to.yyyymmdd() };
    let GatewayReply::FillsRange { days } = desk.call(&a, call(from, today)).await.unwrap() else { panic!() };
    assert_eq!(days.iter().map(|day| (day.day.clone(), day.items.len())).collect::<Vec<_>>(), vec![(weekdays[0].yyyymmdd(), 1)]);
    assert_eq!(days[0].items[0].filled_at_ms, clock_ms_on_day_of("100000", account_noon(weekdays[0])).unwrap());
    let asked: Vec<String> = desk.kiwoom.sent("kt00007").iter().map(|sent| serde_json::from_str::<serde_json::Value>(&sent.body).unwrap()["ord_dt"].as_str().unwrap().to_owned()).collect();
    assert_eq!(asked, weekdays.iter().map(|day| day.yyyymmdd()).collect::<Vec<_>>());
    for (from, to) in [(today, from), (today, today.add_days(1)), (today.add_days(-31), today)] {
        assert_eq!(desk.call(&a, call(from, to)).await.unwrap_err().code, GatewayErrorCode::Unsupported, "{from:?}~{to:?}");
    }
    assert_eq!(desk.kiwoom.sent("kt00007").len(), weekdays.len());
}

fn account_noon(day: domain::KstDate) -> i64 {
    domain::KstTime::from_kst_civil(day, domain::TimeOfDay::hms(12, 0, 0).unwrap()).unix() * 1000
}

#[tokio::test(start_paused = true)]
async fn kis_fills_over_a_range_come_in_one_query_and_split_by_order_date() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    let ok = |body: serde_json::Value| { let mut body = body; body["rt_cd"] = "0".into(); body["msg_cd"] = "KIOK0000".into(); body.to_string() };
    let today = domain::KstTime::from_unix(NOW_MS / 1000).kst_date();
    let (earlier, later) = (today.add_days(-3).yyyymmdd(), today.add_days(-1).yyyymmdd());
    desk.kis.queued.lock().unwrap().push_back((200, None, ok(serde_json::json!({ "output1": [
        { "ord_dt": later, "odno": "0000501", "pdno": "005930", "sll_buy_dvsn_cd": "02", "tot_ccld_qty": "1", "avg_prvs": "71000", "ord_tmd": "093000", "excg_id_dvsn_Cd": "KRX" },
        { "ord_dt": earlier, "odno": "0000502", "pdno": "005930", "sll_buy_dvsn_cd": "01", "tot_ccld_qty": "2", "avg_prvs": "70000", "ord_tmd": "100000", "excg_id_dvsn_Cd": "KRX" }
    ], "ctx_area_fk100": "", "ctx_area_nk100": "" }))));
    let GatewayReply::FillsRange { days } = desk.call(&a, GatewayCall::FillsRange { target: kis_target("12345678-01"), from: today.add_days(-5).yyyymmdd(), to: today.yyyymmdd() }).await.unwrap() else { panic!() };
    assert_eq!(days.iter().map(|day| (day.day.clone(), day.items[0].order_no.as_str().to_owned())).collect::<Vec<_>>(), vec![(earlier, "0000502".to_owned()), (later, "0000501".to_owned())]);
    let sent: Vec<KisSent> = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.path != KIS_TOKEN_PATH).cloned().collect();
    let query = |name: &str| sent[0].query.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap_or_default();
    assert_eq!((query("INQR_STRT_DT"), query("INQR_END_DT")), (today.add_days(-5).yyyymmdd(), today.yyyymmdd()));
}

#[tokio::test(start_paused = true)]
async fn bars_read_one_kiwoom_chart_page_with_the_users_key_and_return_the_continuation() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let row = |dt: &str, close: &str| serde_json::json!({ "dt": dt, "open_pric": "70000", "high_pric": "72000", "low_pric": "69000", "cur_prc": close, "trde_qty": "1000" });
    desk.kiwoom.queue("ka10081", (200, Some("next-1".to_owned()), ok(serde_json::json!({ "stk_dt_pole_chart_qry": [row("20251128", "71000"), row("20251127", "70500")] }))));
    let call = |cursor: Option<&str>| GatewayCall::Bars { symbol: symbol("005930"), venue: contract::gateway::BarVenue::Combined, period: "D".to_owned(), cursor: cursor.map(str::to_owned) };
    let GatewayReply::Bars { bars, current, next, unknown_symbol } = desk.call(&a, call(None)).await.unwrap() else { panic!() };
    assert_eq!(current, None);
    assert_eq!(bars.iter().map(|bar| (bar.close_centi, bar.volume)).collect::<Vec<_>>(), vec![(7_050_000, 1000), (7_100_000, 1000)]);
    assert!(bars[0].t < bars[1].t);
    assert_eq!((next.as_deref(), unknown_symbol), (Some("next-1"), false));
    let sent = desk.kiwoom.sent("ka10081");
    assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[0].body).unwrap()["stk_cd"], "005930_AL");
    assert_eq!(sent[0].cont, None);
    desk.kiwoom.queue("ka10081", (200, None, ok(serde_json::json!({ "stk_dt_pole_chart_qry": [{ "dt": "", "cntr_tm": "", "open_pric": "", "high_pric": "", "low_pric": "", "cur_prc": "", "trde_qty": "" }] }))));
    let GatewayReply::Bars { unknown_symbol, .. } = desk.call(&a, call(Some("next-1"))).await.unwrap() else { panic!() };
    assert!(unknown_symbol);
    assert_eq!(desk.kiwoom.sent("ka10081")[1].cont.as_deref(), Some("next-1"));
    assert_eq!(desk.call(&a, GatewayCall::Bars { symbol: symbol("005930"), venue: contract::gateway::BarVenue::Krx, period: "Q".to_owned(), cursor: None }).await.unwrap_err().code, GatewayErrorCode::Unsupported);
}


#[tokio::test(start_paused = true)]
async fn a_rejected_day_inside_a_kiwoom_fill_range_is_skipped_and_the_other_days_still_come_back() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let today = domain::KstTime::from_unix(NOW_MS / 1000).kst_date();
    let from = today.add_days(-6);
    let weekdays: Vec<domain::KstDate> = (0..7).map(|offset| from.add_days(offset)).filter(|day| !matches!(day.weekday(), domain::Weekday::Sat | domain::Weekday::Sun)).collect();
    let row = serde_json::json!({ "ord_no": "0000411", "stk_cd": "005930", "io_tp_nm": "현금매수", "cntr_qty": "1", "cntr_uv": "70000", "cnfm_tm": "100000", "dmst_stex_tp": "KRX" });
    desk.kiwoom.queue("kt00007", (200, None, serde_json::json!({ "return_code": 2, "return_msg": "[2000](571489:장이 열리지 않는 날입니다)" }).to_string()));
    for index in 1..weekdays.len() {
        let rows = if index == weekdays.len() - 1 { vec![row.clone()] } else { Vec::new() };
        desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": rows }))));
    }
    let GatewayReply::FillsRange { days } = desk.call(&a, GatewayCall::FillsRange { target: kiwoom_target(ACCOUNT), from: from.yyyymmdd(), to: today.yyyymmdd() }).await.unwrap() else { panic!() };
    assert_eq!(days.iter().map(|day| day.day.clone()).collect::<Vec<_>>(), vec![weekdays[weekdays.len() - 1].yyyymmdd()]);
    assert_eq!(desk.kiwoom.sent("kt00007").len(), weekdays.len());
}

#[tokio::test(start_paused = true)]
async fn kis_range_fills_skip_unfilled_rows_before_reading_their_date_and_a_single_day_tolerates_a_blank_date() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kis, "ks")]).await;
    let ok = |body: serde_json::Value| { let mut body = body; body["rt_cd"] = "0".into(); body["msg_cd"] = "KIOK0000".into(); body.to_string() };
    let today = domain::KstTime::from_unix(NOW_MS / 1000).kst_date();
    desk.kis.queued.lock().unwrap().push_back((200, None, ok(serde_json::json!({ "output1": [
        { "ord_dt": "", "odno": "0000601", "pdno": "005930", "sll_buy_dvsn_cd": "02", "tot_ccld_qty": "0", "avg_prvs": "0", "ord_tmd": "093000", "excg_id_dvsn_Cd": "KRX" },
        { "ord_dt": "", "odno": "0000602", "pdno": "005930", "sll_buy_dvsn_cd": "02", "tot_ccld_qty": "3", "avg_prvs": "70000", "ord_tmd": "094000", "excg_id_dvsn_Cd": "KRX" }
    ], "ctx_area_fk100": "", "ctx_area_nk100": "" }))));
    let GatewayReply::FillsRange { days } = desk.call(&a, GatewayCall::FillsRange { target: kis_target("12345678-01"), from: today.yyyymmdd(), to: today.yyyymmdd() }).await.unwrap() else { panic!() };
    assert_eq!(days.iter().map(|day| (day.day.clone(), day.items.len())).collect::<Vec<_>>(), vec![(today.yyyymmdd(), 1)]);
}


#[tokio::test(start_paused = true)]
async fn the_open_bar_from_the_users_key_comes_back_as_current_not_as_a_confirmed_bar() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let a = tenant(1, CELL);
    desk.connect(&a, vec![key(Broker::Kiwoom, "kw")]).await;
    let minute = |offset: i64| {
        let at = domain::KstTime::from_unix(NOW_MS / 1000 - NOW_MS / 1000 % 60 + offset * 60);
        format!("{}{:02}{:02}00", at.kst_date().yyyymmdd(), at.kst_time_of_day().secs() / 3600, at.kst_time_of_day().secs() / 60 % 60)
    };
    let row = |cntr_tm: String, close: &str| serde_json::json!({ "cntr_tm": cntr_tm, "open_pric": "70000", "high_pric": "72000", "low_pric": "69000", "cur_prc": close, "trde_qty": "1000" });
    desk.kiwoom.queue("ka10080", (200, None, ok(serde_json::json!({ "stk_min_pole_chart_qry": [row(minute(0), "71500"), row(minute(-1), "70500")] }))));
    let GatewayReply::Bars { bars, current, .. } = desk.call(&a, GatewayCall::Bars { symbol: symbol("005930"), venue: contract::gateway::BarVenue::Combined, period: "1m".to_owned(), cursor: None }).await.unwrap() else { panic!() };
    assert_eq!(bars.iter().map(|bar| bar.close_centi).collect::<Vec<_>>(), vec![7_050_000]);
    assert_eq!(current.map(|bar| bar.close_centi), Some(7_150_000));
}
