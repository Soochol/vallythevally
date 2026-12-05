mod common;

use std::sync::Arc;
use std::time::Duration;

use broker_gw::*;
use common::device::Device;
use common::scripted::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::audit::{AuditEvent, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{AccountUpdate, GatewayCall, GatewayErrorCode, GatewayEvent, GatewayReply, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use tokio::sync::broadcast::Receiver;

fn buy() -> OrderCommand {
    OrderCommand::Place { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 71_000 }, quantity: 1 }
}

fn open_row(order_no: &str) -> serde_json::Value {
    serde_json::json!({ "acnt_no": ACCOUNT, "ord_no": order_no, "stk_cd": "005930", "ord_qty": "1", "ord_pric": "71000", "oso_qty": "1", "io_tp_nm": "+매수", "trde_tp": "보통", "tm": "200640", "stex_tp": "1", "stex_tp_txt": "KRX", "sor_yn": "N" })
}

fn queue_seen(desk: &Desk, open: &[&str]) {
    desk.kiwoom.queue("ka10075", (200, None, ok(serde_json::json!({ "oso": open.iter().map(|no| open_row(no)).collect::<Vec<_>>() }))));
    desk.kiwoom.queue("kt00007", (200, None, ok(serde_json::json!({ "acnt_ord_cntr_prps_dtl": [] }))));
}

fn accepted(order_no: &str) -> Reply {
    (200, None, ok(serde_json::json!({ "ord_no": order_no, "dmst_stex_tp": "KRX" })))
}

fn key_of(text: &str) -> IdempotencyKey {
    IdempotencyKey::parse(text).unwrap()
}

async fn ready(desk: &Desk, device: &Device) -> TenantCtx {
    let ctx = device.tenant(1);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.call(&ctx, device.switch_on(desk.now())).await.unwrap();
    ctx
}

async fn lose_one_order(desk: &Desk, device: &Device, ctx: &TenantCtx, key: &str) {
    desk.kiwoom.lost.lock().unwrap().insert("kt10000".to_owned(), 1);
    let error = desk.call(ctx, device.order(key, buy(), desk.now())).await.unwrap_err();
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::Unknown, true));
}

async fn sweep_once(desk: &Desk) -> usize {
    let now = || desk.now();
    sweep(&desk.cell, &desk.transports, &desk.audit, &now).await
}

async fn next_event(events: &mut Receiver<GatewayEvent>) -> GatewayEvent {
    tokio::time::timeout(Duration::from_secs(30), events.recv()).await.unwrap().unwrap()
}

fn resolved_event(key: &str, order_no: Option<&str>, by: OrderResolvedBy) -> GatewayEvent {
    GatewayEvent::OrderResolved { target: kiwoom_target(ACCOUNT), idempotency_key: key_of(key), order_no: order_no.map(|no| OrderNo::parse(no).unwrap()), by }
}

fn resolutions(desk: &Desk) -> Vec<OrderAuditResult> {
    desk.audit.records().into_iter().filter_map(|record| match record.event {
        AuditEvent::OrderResult { result: result @ OrderAuditResult::Resolved { .. }, .. } => Some(result),
        _ => None,
    }).collect()
}

#[tokio::test(start_paused = true)]
async fn an_unknown_order_with_one_matching_open_order_is_confirmed_without_sending_again() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&ctx).unwrap();
    lose_one_order(&desk, &device, &ctx, "order-key-000000001").await;
    queue_seen(&desk, &["0000900"]);
    assert_eq!(sweep_once(&desk).await, 1);
    assert_eq!(next_event(&mut events).await, resolved_event("order-key-000000001", Some("0000900"), OrderResolvedBy::Probe));
    assert_eq!(resolutions(&desk), vec![OrderAuditResult::Resolved { order_no: Some(OrderNo::parse("0000900").unwrap()), by: OrderResolvedBy::Probe }]);
    let again = desk.call(&ctx, device.order("order-key-000000001", buy(), desk.now())).await.unwrap();
    assert_eq!(again, GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000900").unwrap(), duplicate: true });
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
    assert_eq!(sweep_once(&desk).await, 0);
}

#[tokio::test(start_paused = true)]
async fn no_candidate_twice_in_a_row_confirms_not_placed_and_lifts_the_fence() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&ctx).unwrap();
    lose_one_order(&desk, &device, &ctx, "order-key-000000002").await;
    queue_seen(&desk, &[]);
    assert_eq!(sweep_once(&desk).await, 0);
    let held = desk.call(&ctx, device.order("order-key-000000003", buy(), desk.now())).await.unwrap_err();
    assert_eq!((held.code, held.manual_action_required), (GatewayErrorCode::UnknownPending, false));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);

    queue_seen(&desk, &[]);
    assert_eq!(sweep_once(&desk).await, 0);
    tokio::time::advance(Duration::from_millis(ABSENT_RECHECK_MS as u64 + 100)).await;
    assert_eq!(sweep_once(&desk).await, 1);
    assert_eq!(next_event(&mut events).await, resolved_event("order-key-000000002", None, OrderResolvedBy::Probe));
    desk.kiwoom.queue("kt10000", accepted("0000901"));
    assert_eq!(desk.call(&ctx, device.order("order-key-000000003", buy(), desk.now())).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000901").unwrap(), duplicate: false });
}

#[tokio::test(start_paused = true)]
async fn two_candidates_wait_for_a_person_who_can_release_the_fence_while_cancels_pass_meanwhile() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&ctx).unwrap();
    lose_one_order(&desk, &device, &ctx, "order-key-000000004").await;
    queue_seen(&desk, &["0000910", "0000911"]);
    assert_eq!(sweep_once(&desk).await, 0);
    queue_seen(&desk, &["0000910", "0000911"]);
    tokio::time::advance(Duration::from_secs(10)).await;
    assert_eq!(sweep_once(&desk).await, 0);
    let held = desk.call(&ctx, device.order("order-key-000000005", buy(), desk.now())).await.unwrap_err();
    assert_eq!((held.code, held.manual_action_required), (GatewayErrorCode::UnknownPending, true));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);

    desk.kiwoom.queue("ka10075", (200, None, ok(serde_json::json!({ "oso": [open_row("0000910")] }))));
    desk.kiwoom.queue("kt10003", accepted("0000912"));
    let cancel = OrderCommand::Cancel { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: OrderNo::parse("0000910").unwrap(), quantity: None };
    assert_eq!(desk.call(&ctx, device.order("order-key-000000006", cancel, desk.now())).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000912").unwrap(), duplicate: false });

    let unknown_key = device.resolve("order-key-000000099", None, desk.now());
    assert_eq!(desk.call(&ctx, unknown_key).await.unwrap_err().code, GatewayErrorCode::BusinessRejected);
    let stranger = Device::new();
    let foreign = stranger.resolve("order-key-000000004", Some("0000911"), desk.now());
    assert_eq!(desk.call(&ctx, foreign).await.unwrap_err().code, GatewayErrorCode::BadSignature);
    let GatewayCall::ResolveOrder { mut resolution } = device.resolve("order-key-000000004", Some("0000911"), desk.now()) else { unreachable!() };
    resolution.order_no = Some(OrderNo::parse("0000910").unwrap());
    assert_eq!(desk.call(&ctx, GatewayCall::ResolveOrder { resolution }).await.unwrap_err().code, GatewayErrorCode::BadSignature);
    let stale = device.resolve("order-key-000000004", Some("0000911"), desk.now() - 10 * 60 * 1000);
    assert_eq!(desk.call(&ctx, stale).await.unwrap_err().code, GatewayErrorCode::StaleSignature);
    assert!(resolutions(&desk).is_empty(), "서명이 맞지 않는 확정은 장부와 감사에 닿지 않는다");
    let by_user = device.resolve("order-key-000000004", Some("0000911"), desk.now());
    assert_eq!(desk.call(&ctx, by_user).await.unwrap(), GatewayReply::Done);
    assert_eq!(next_event(&mut events).await, resolved_event("order-key-000000004", Some("0000911"), OrderResolvedBy::User));
    assert_eq!(resolutions(&desk), vec![OrderAuditResult::Resolved { order_no: Some(OrderNo::parse("0000911").unwrap()), by: OrderResolvedBy::User }]);
    desk.kiwoom.queue("kt10000", accepted("0000913"));
    assert!(desk.call(&ctx, device.order("order-key-000000005", buy(), desk.now())).await.is_ok());
}

#[tokio::test(start_paused = true)]
async fn three_failed_lookups_hand_the_order_to_a_person_and_keep_the_fence() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    lose_one_order(&desk, &device, &ctx, "order-key-000000007").await;
    desk.kiwoom.lost.lock().unwrap().insert("ka10075".to_owned(), usize::from(MAX_PROBE_FAILURES));
    for _ in 0..MAX_PROBE_FAILURES {
        assert_eq!(sweep_once(&desk).await, 0);
        tokio::time::advance(Duration::from_millis(PROBE_RETRY_MS as u64 + 100)).await;
    }
    assert_eq!(desk.kiwoom.sent("ka10075").len(), usize::from(MAX_PROBE_FAILURES));
    assert_eq!(sweep_once(&desk).await, 0);
    assert_eq!(desk.kiwoom.sent("ka10075").len(), usize::from(MAX_PROBE_FAILURES));
    let held = desk.call(&ctx, device.order("order-key-000000008", buy(), desk.now())).await.unwrap_err();
    assert_eq!((held.code, held.manual_action_required), (GatewayErrorCode::UnknownPending, true));
}

#[tokio::test(start_paused = true)]
async fn a_fill_notice_for_the_account_wakes_the_lookup_and_names_itself_as_the_reason() {
    let socket = Arc::new(ScriptedSocket::default());
    let desk = Desk::new(Arc::new(SharedSocket(socket.clone())));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    let mut events = desk.cell.lock().unwrap().subscribe(&ctx).unwrap();
    let mut peer = socket.prepare();
    assert_eq!(desk.call(&ctx, GatewayCall::WatchAccount { target: kiwoom_target(ACCOUNT) }).await.unwrap(), GatewayReply::Done);
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"REG","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    assert!(matches!(next_event(&mut events).await, GatewayEvent::Session { .. }));

    lose_one_order(&desk, &device, &ctx, "order-key-000000009").await;
    queue_seen(&desk, &[]);
    assert_eq!(sweep_once(&desk).await, 0);
    let notice = serde_json::json!({ "trnm": "REAL", "data": [{ "type": "00", "name": "주문체결", "item": "", "values": { "9201": ACCOUNT, "9203": "0000920", "913": "체결", "915": "1", "911": "1" } }] });
    peer.push.send(notice.to_string()).unwrap();
    assert_eq!(next_event(&mut events).await, GatewayEvent::Account { target: kiwoom_target(ACCOUNT), update: AccountUpdate::OrderChanged { order_no: Some(OrderNo::parse("0000920").unwrap()), filled_quantity: Some(1) } });
    queue_seen(&desk, &["0000920"]);
    assert_eq!(sweep_once(&desk).await, 1);
    assert_eq!(next_event(&mut events).await, resolved_event("order-key-000000009", Some("0000920"), OrderResolvedBy::FillNotice));
}

#[tokio::test(start_paused = true)]
async fn a_restarted_cell_revives_intents_without_a_result_and_never_sends_them_again() {
    let first = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&first, &device).await;
    lose_one_order(&first, &device, &ctx, "order-key-000000010").await;
    assert_eq!(first.kiwoom.sent("kt10000").len(), 1);

    let mut second = Desk::new(Arc::new(NoAccountSocket));
    second.audit = first.audit.clone();
    let ctx = ready(&second, &device).await;
    let held = second.call(&ctx, device.order("order-key-000000011", buy(), second.now())).await.unwrap_err();
    assert_eq!(held.code, GatewayErrorCode::UnknownPending);
    let mut events = second.cell.lock().unwrap().subscribe(&ctx).unwrap();
    queue_seen(&second, &["0000930"]);
    assert_eq!(sweep_once(&second).await, 1);
    assert_eq!(next_event(&mut events).await, resolved_event("order-key-000000010", Some("0000930"), OrderResolvedBy::Probe));
    let again = second.call(&ctx, device.order("order-key-000000010", buy(), second.now())).await.unwrap();
    assert_eq!(again, GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000930").unwrap(), duplicate: true });
    assert!(second.kiwoom.sent("kt10000").is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_cell_that_cannot_read_its_intents_refuses_orders_instead_of_guessing() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = device.tenant(1);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.audit.refuse(true);
    let refused = desk.call(&ctx, device.order("order-key-000000012", buy(), desk.now())).await.unwrap_err();
    assert_eq!(refused.code, GatewayErrorCode::BrokerUnavailable);
    assert!(desk.kiwoom.sent("kt10000").is_empty());
}

#[tokio::test(start_paused = true)]
async fn after_a_restart_an_order_the_previous_cell_accepted_for_another_key_is_not_claimed_by_the_lost_one() {
    let first = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&first, &device).await;
    first.kiwoom.queue("kt10000", accepted("0000900"));
    assert_eq!(first.call(&ctx, device.order("order-key-000000020", buy(), first.now())).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000900").unwrap(), duplicate: false });
    lose_one_order(&first, &device, &ctx, "order-key-000000021").await;

    let mut second = Desk::new(Arc::new(NoAccountSocket));
    second.audit = first.audit.clone();
    let ctx = ready(&second, &device).await;
    let mut events = second.cell.lock().unwrap().subscribe(&ctx).unwrap();
    queue_seen(&second, &["0000900"]);
    assert_eq!(sweep_once(&second).await, 0);
    assert!(events.try_recv().is_err());
    queue_seen(&second, &["0000900"]);
    tokio::time::advance(Duration::from_millis(ABSENT_RECHECK_MS as u64 + 100)).await;
    assert_eq!(sweep_once(&second).await, 1);
    assert_eq!(next_event(&mut events).await, resolved_event("order-key-000000021", None, OrderResolvedBy::Probe));
}

#[tokio::test(start_paused = true)]
async fn an_unknown_order_from_a_short_outage_is_reconciled_automatically_once_the_gate_reopens() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    desk.kiwoom.queue("kt10000", (200, None, "<html><body>maintenance</body></html>".to_owned()));
    let lost = desk.call(&ctx, device.order("order-key-000000022", buy(), desk.now())).await.unwrap_err();
    assert_eq!(lost.code, GatewayErrorCode::Unknown);
    for _ in 0..=MAX_PROBE_FAILURES {
        tokio::time::advance(Duration::from_millis(PROBE_RETRY_MS as u64 + 100)).await;
        assert_eq!(sweep_once(&desk).await, 0);
    }
    assert!(desk.kiwoom.sent("ka10075").is_empty());
    tokio::time::advance(Duration::from_secs(31)).await;
    queue_seen(&desk, &["0000950"]);
    assert_eq!(sweep_once(&desk).await, 1);
    desk.kiwoom.queue("kt10000", accepted("0000951"));
    assert!(desk.call(&ctx, device.order("order-key-000000023", buy(), desk.now())).await.is_ok());
}

#[tokio::test(start_paused = true)]
async fn an_unknown_order_from_an_earlier_day_is_left_to_a_person_instead_of_being_confirmed_not_placed() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device).await;
    lose_one_order(&desk, &device, &ctx, "order-key-000000024").await;
    tokio::time::advance(Duration::from_secs(5 * 3_600)).await;
    for _ in 0..2 {
        queue_seen(&desk, &[]);
        assert_eq!(sweep_once(&desk).await, 0);
        tokio::time::advance(Duration::from_millis(ABSENT_RECHECK_MS as u64 + 100)).await;
    }
    assert!(resolutions(&desk).is_empty());
    assert!(desk.kiwoom.sent("ka10075").is_empty());
    let held = desk.call(&ctx, device.order("order-key-000000025", buy(), desk.now())).await.unwrap_err();
    assert_eq!((held.code, held.manual_action_required), (GatewayErrorCode::UnknownPending, true));
}
