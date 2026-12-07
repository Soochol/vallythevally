mod common;

use std::sync::Arc;

use broker_gw::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::audit::{AuditEvent, OrderAuditResult};
use contract::device::{DevicePublicKey, DeviceSignature};
use contract::gateway::{GatewayCall, GatewayErrorCode, GatewayReply, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, SignedOrder, SignedOrderSwitch};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};

const RATE_LIMITED: &str = include_str!("../../server/tests/fixtures/kiwoom/err_1700.json");

struct Device {
    pair: EcdsaKeyPair,
    rng: SystemRandom,
}

impl Device {
    fn new() -> Device {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        Device { pair: EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap(), rng }
    }

    fn public_key(&self) -> DevicePublicKey {
        DevicePublicKey::parse(self.pair.public_key().as_ref()).unwrap()
    }

    fn sign(&self, message: &str) -> DeviceSignature {
        DeviceSignature::from_bytes(self.pair.sign(&self.rng, message.as_bytes()).unwrap().as_ref().try_into().unwrap())
    }

    fn tenant(&self, account: u8) -> TenantCtx {
        tenant_with_device(account, self.public_key().fingerprint(), CELL)
    }

    fn switch(&self, enabled: bool, signed_at_ms: i64) -> GatewayCall {
        GatewayCall::OrderSwitch { switch: SignedOrderSwitch { device_key: self.public_key(), enabled, signed_at_ms, signature: self.sign(&SignedOrderSwitch::signing_input(enabled, signed_at_ms)) } }
    }

    fn order(&self, key: &str, command: OrderCommand, signed_at_ms: i64) -> SignedOrder {
        let mut order = SignedOrder { device_key: self.public_key(), command, idempotency_key: IdempotencyKey::parse(key).unwrap(), signed_at_ms, signature: DeviceSignature::from_bytes([0; 64]) };
        order.signature = self.sign(&order.signing_input());
        order
    }
}

fn buy(quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 71_000 }, quantity }
}

fn accepted(order_no: &str) -> Reply {
    (200, None, ok(serde_json::json!({ "ord_no": order_no, "dmst_stex_tp": "KRX" })))
}

async fn ready(desk: &Desk, device: &Device, account: u8, keys: Vec<contract::envelope::BrokerKey>) -> TenantCtx {
    let ctx = device.tenant(account);
    desk.connect(&ctx, keys).await;
    assert_eq!(desk.call(&ctx, device.switch(true, desk.now())).await.unwrap(), GatewayReply::OrderSwitch { enabled: true });
    ctx
}

fn intents(desk: &Desk) -> usize {
    desk.audit.records().iter().filter(|record| matches!(record.event, AuditEvent::OrderIntent { .. })).count()
}

#[tokio::test(start_paused = true)]
async fn the_order_switch_starts_off_and_nothing_reaches_the_broker() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = device.tenant(1);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    assert!(!desk.cell.lock().unwrap().actor(&ctx).unwrap().order_switch());
    let order = device.order("order-key-000000001", buy(1), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order, cash_only: false }).await.unwrap_err().code, GatewayErrorCode::OrderSwitchOff);
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    assert_eq!(intents(&desk), 0);
}

#[tokio::test(start_paused = true)]
async fn unsigned_forged_foreign_or_stale_orders_never_reach_the_broker() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let now = desk.now();
    let mut unsigned = device.order("order-key-000000002", buy(1), now);
    unsigned.signature = DeviceSignature::from_bytes([0; 64]);
    let mut tampered = device.order("order-key-000000003", buy(1), now);
    tampered.command = buy(100);
    let stranger = Device::new();
    let foreign = stranger.order("order-key-000000004", buy(1), now);
    let mut foreign_key_own_signature = device.order("order-key-000000005", buy(1), now);
    foreign_key_own_signature.device_key = stranger.public_key();
    let stale = device.order("order-key-000000006", buy(1), now - 31_000);
    for (order, code) in [(unsigned, GatewayErrorCode::BadSignature), (tampered, GatewayErrorCode::BadSignature), (foreign, GatewayErrorCode::BadSignature), (foreign_key_own_signature, GatewayErrorCode::BadSignature), (stale, GatewayErrorCode::StaleSignature)] {
        assert_eq!(desk.call(&ctx, GatewayCall::Order { order, cash_only: false }).await.unwrap_err().code, code);
    }
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    assert_eq!(intents(&desk), 0);
}

#[tokio::test(start_paused = true)]
async fn one_idempotency_key_reaches_the_broker_once() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("kt10000", accepted("0000123"));
    let order = device.order("order-key-000000010", buy(3), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false }).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000123").unwrap(), duplicate: false });
    let sent = desk.kiwoom.sent("kt10000");
    assert_eq!(sent.len(), 1);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[0].body).unwrap(), serde_json::json!({ "dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "71000", "trde_tp": "0" }));
    assert_eq!(sent[0].token.as_deref(), Some("SYNTH-KIWOOM-TOKEN"));

    let again = device.order("order-key-000000010", buy(3), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: again, cash_only: false }).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000123").unwrap(), duplicate: true });
    let changed = device.order("order-key-000000010", buy(4), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: changed, cash_only: false }).await.unwrap_err().code, GatewayErrorCode::IdempotencyConflict);
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);

    let events: Vec<_> = desk.audit.records().into_iter().map(|record| record.event).filter(|event| !matches!(event, AuditEvent::OrderSwitch { .. })).collect();
    let key = IdempotencyKey::parse("order-key-000000010").unwrap();
    assert_eq!(events, vec![
        AuditEvent::OrderIntent { idempotency_key: key.clone(), command: buy(3) },
        AuditEvent::OrderResult { idempotency_key: key.clone(), result: OrderAuditResult::Accepted { order_no: OrderNo::parse("0000123").unwrap() } },
        AuditEvent::OrderResult { idempotency_key: key, result: OrderAuditResult::Duplicate },
    ]);
    assert!(desk.audit.records().iter().all(|record| record.account == ctx.account() && record.device_key == Some(ctx.device_key())));
}

#[tokio::test(start_paused = true)]
async fn concurrent_copies_of_one_order_wait_for_the_single_send() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.call(&ctx, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    desk.kiwoom.queue("kt10000", (429, None, RATE_LIMITED.to_owned()));
    desk.kiwoom.queue("kt10000", accepted("0000124"));
    let order = device.order("order-key-000000020", buy(1), desk.now());
    let (first, second) = tokio::join!(desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false }), async {
        tokio::task::yield_now().await;
        desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false }).await
    });
    let replies = [first.unwrap(), second.unwrap()];
    assert!(replies.contains(&GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000124").unwrap(), duplicate: false }));
    assert!(replies.contains(&GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000124").unwrap(), duplicate: true }));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 2);
    assert_eq!(intents(&desk), 1);
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_order_is_resent_at_most_twice_and_a_lost_one_is_never_resent() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.call(&ctx, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    for _ in 0..3 {
        desk.kiwoom.queue("kt10000", (429, None, RATE_LIMITED.to_owned()));
    }
    let limited = device.order("order-key-000000030", buy(1), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: limited, cash_only: false }).await.unwrap_err().code, GatewayErrorCode::RateLimited);
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1 + usize::from(ORDER_RATE_LIMIT_RESENDS));

    desk.kiwoom.lost.lock().unwrap().insert("kt10000".to_owned(), 1);
    let lost = device.order("order-key-000000031", buy(1), desk.now());
    let error = desk.call(&ctx, GatewayCall::Order { order: lost.clone(), cash_only: false }).await.unwrap_err();
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::Unknown, true));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 4);
    let again = device.order("order-key-000000031", buy(1), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: again, cash_only: false }).await.unwrap_err().code, GatewayErrorCode::Unknown);
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 4);
    assert!(desk.audit.records().iter().any(|record| matches!(&record.event, AuditEvent::OrderResult { result: OrderAuditResult::Unknown, .. })));
}

#[tokio::test(start_paused = true)]
async fn without_an_intent_record_nothing_is_sent_and_the_key_stays_usable() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.audit.refuse(true);
    let order = device.order("order-key-000000040", buy(1), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false }).await.unwrap_err().code, GatewayErrorCode::BrokerUnavailable);
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    desk.audit.refuse(false);
    desk.kiwoom.queue("kt10000", accepted("0000400"));
    let retry = device.order("order-key-000000040", buy(1), desk.now());
    assert!(desk.call(&ctx, GatewayCall::Order { order: retry, cash_only: false }).await.is_ok());
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_waiting_copy_of_an_order_that_was_never_sent_gets_the_same_refusal_and_no_duplicate_record() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let power = (200, Some("N".to_owned()), ok(serde_json::json!({ "aplc_rt": "100.00", "min_ord_alow_amt": "213000", "min_ord_alowq": "2", "entr": "213000", "uncla": "0" })));
    desk.kiwoom.queue("kt00011", power);
    desk.kiwoom.delay_next("kt00011", std::time::Duration::from_millis(50));
    let order = device.order("order-key-000000041", buy(3), desk.now());
    let (first, second) = tokio::join!(desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: true }), async {
        tokio::task::yield_now().await;
        desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: true }).await
    });
    let (first, second) = (first.unwrap_err(), second.unwrap_err());
    assert_eq!((first.code, first.manual_action_required), (GatewayErrorCode::OverCashLimit, false));
    assert_eq!((second.code, second.manual_action_required), (GatewayErrorCode::OverCashLimit, false));
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    assert!(desk.audit.records().iter().all(|record| !matches!(&record.event, AuditEvent::OrderResult { .. })));
}

#[tokio::test(start_paused = true)]
async fn the_switch_needs_a_newer_signature_and_turning_on_needs_an_audit_record() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = device.tenant(1);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    let now = desk.now();
    desk.audit.refuse(true);
    assert_eq!(desk.call(&ctx, device.switch(true, now)).await.unwrap_err().code, GatewayErrorCode::BrokerUnavailable);
    assert!(!desk.cell.lock().unwrap().actor(&ctx).unwrap().order_switch());
    desk.audit.refuse(false);
    assert!(desk.call(&ctx, device.switch(true, now + 1)).await.is_ok());
    assert_eq!(desk.call(&ctx, device.switch(false, now)).await.unwrap_err().code, GatewayErrorCode::StaleSignature);
    assert!(desk.cell.lock().unwrap().actor(&ctx).unwrap().order_switch());
    desk.audit.refuse(true);
    assert_eq!(desk.call(&ctx, device.switch(false, now + 2)).await.unwrap(), GatewayReply::OrderSwitch { enabled: false });
    let stranger = Device::new();
    let foreign = GatewayCall::OrderSwitch { switch: SignedOrderSwitch { device_key: stranger.public_key(), enabled: true, signed_at_ms: now + 3, signature: stranger.sign(&SignedOrderSwitch::signing_input(true, now + 3)) } };
    assert_eq!(desk.call(&ctx, foreign).await.unwrap_err().code, GatewayErrorCode::BadSignature);
}

#[tokio::test(start_paused = true)]
async fn kiwoom_amend_and_cancel_find_the_original_route_and_remaining_quantity() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let open = || (200, None, ok(serde_json::json!({ "oso": [{ "acnt_no": ACCOUNT, "ord_no": "0000555", "stk_cd": "005930", "ord_qty": "10", "ord_pric": "70000", "oso_qty": "6", "io_tp_nm": "+매수", "trde_tp": "보통", "tm": "090000", "stex_tp": "2", "stex_tp_txt": "NXT", "sor_yn": "N" }] })));
    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("kt10002", accepted("0000556"));
    let amend = OrderCommand::Amend { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: OrderNo::parse("0000555").unwrap(), price: OrderPrice::Limit { price: 70_500 }, quantity: 6 };
    assert!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000050", amend, desk.now()), cash_only: false }).await.is_ok());
    assert_eq!(serde_json::from_str::<serde_json::Value>(&desk.kiwoom.sent("kt10002")[0].body).unwrap(), serde_json::json!({ "dmst_stex_tp": "NXT", "orig_ord_no": "0000555", "stk_cd": "005930", "mdfy_qty": "6", "mdfy_uv": "70500" }));

    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("kt10003", accepted("0000557"));
    let cancel = OrderCommand::Cancel { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: OrderNo::parse("0000555").unwrap(), quantity: None };
    assert!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000051", cancel, desk.now()), cash_only: false }).await.is_ok());
    assert_eq!(serde_json::from_str::<serde_json::Value>(&desk.kiwoom.sent("kt10003")[0].body).unwrap()["cncl_qty"], "6");

    desk.kiwoom.queue("ka10075", open());
    let missing = OrderCommand::Cancel { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: OrderNo::parse("0000999").unwrap(), quantity: None };
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000052", missing, desk.now()), cash_only: false }).await.unwrap_err().code, GatewayErrorCode::BusinessRejected);
    let market_amend = OrderCommand::Amend { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: OrderNo::parse("0000555").unwrap(), price: OrderPrice::Market, quantity: 1 };
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000053", market_amend, desk.now()), cash_only: false }).await.unwrap_err().code, GatewayErrorCode::Unsupported);
    assert_eq!(desk.kiwoom.sent("kt10003").len(), 1);
    assert!(!desk.audit.records().iter().any(|record| matches!(&record.event, contract::audit::AuditEvent::OrderIntent { idempotency_key, .. } if idempotency_key.as_str() == "order-key-000000053")), "집합 밖 정정은 의도 감사도 남기지 않는다");
}

#[tokio::test(start_paused = true)]
async fn kis_orders_carry_the_account_parts_and_revise_with_the_original_branch() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kis, "ks")]).await;
    let ok = |body: serde_json::Value| {
        let mut body = body;
        body["rt_cd"] = "0".into();
        body["msg_cd"] = "APBK0013".into();
        body.to_string()
    };
    desk.kis.queued.lock().unwrap().push_back((200, None, ok(serde_json::json!({ "output": { "KRX_FWDG_ORD_ORGNO": "91252", "ODNO": "0000700" } }))));
    let sell = OrderCommand::Place { target: kis_target("1234567801"), symbol: symbol("000660"), side: OrderSide::Sell, venue: OrderVenue::Sor, price: OrderPrice::Market, quantity: 2 };
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000060", sell, desk.now()), cash_only: false }).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000700").unwrap(), duplicate: false });
    let writes: Vec<KisSent> = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.body.is_some() && !sent.path.starts_with("/oauth2")).cloned().collect();
    assert_eq!(writes[0].path, "/uapi/domestic-stock/v1/trading/order-cash");
    assert_eq!(writes[0].headers["tr_id"], "TTTC0011U");
    assert_eq!(serde_json::from_str::<serde_json::Value>(writes[0].body.as_deref().unwrap()).unwrap(), serde_json::json!({ "CANO": "12345678", "ACNT_PRDT_CD": "01", "PDNO": "000660", "ORD_DVSN": "01", "ORD_QTY": "2", "ORD_UNPR": "0", "EXCG_ID_DVSN_CD": "SOR", "SLL_TYPE": "01", "CNDT_PRIC": "" }));

    desk.kis.queued.lock().unwrap().extend([
        (200, None, ok(serde_json::json!({ "output": [{ "odno": "0000700", "pdno": "000660", "ord_qty": "2", "ord_unpr": "0", "ord_tmd": "100000", "psbl_qty": "2", "sll_buy_dvsn_cd": "01", "ord_dvsn_cd": "01", "ord_gno_brno": "91252", "excg_id_dvsn_cd": "NXT" }] }))),
        (200, None, ok(serde_json::json!({ "output": { "ODNO": "0000701" } }))),
    ]);
    let cancel = OrderCommand::Cancel { target: kis_target("1234567801"), symbol: symbol("000660"), original_order_no: OrderNo::parse("0000700").unwrap(), quantity: Some(1) };
    assert!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000061", cancel, desk.now()), cash_only: false }).await.is_ok());
    let writes: Vec<KisSent> = desk.kis.sent.lock().unwrap().iter().filter(|sent| sent.body.is_some() && !sent.path.starts_with("/oauth2")).cloned().collect();
    assert_eq!(writes[1].headers["tr_id"], "TTTC0013U");
    assert_eq!(serde_json::from_str::<serde_json::Value>(writes[1].body.as_deref().unwrap()).unwrap(), serde_json::json!({ "CANO": "12345678", "ACNT_PRDT_CD": "01", "KRX_FWDG_ORD_ORGNO": "91252", "ORGN_ODNO": "0000700", "ORD_DVSN": "00", "RVSE_CNCL_DVSN_CD": "02", "ORD_QTY": "1", "ORD_UNPR": "0", "QTY_ALL_ORD_YN": "N", "EXCG_ID_DVSN_CD": "NXT" }));
}

#[tokio::test(start_paused = true)]
async fn another_tenant_cannot_reuse_or_see_an_order_key() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let (alice, bob) = (Device::new(), Device::new());
    let a = ready(&desk, &alice, 1, vec![key(Broker::Kiwoom, "a")]).await;
    let b = ready(&desk, &bob, 2, vec![key(Broker::Kiwoom, "b")]).await;
    desk.kiwoom.queue("kt10000", accepted("0000801"));
    desk.kiwoom.queue("kt10000", accepted("0000802"));
    assert!(desk.call(&a, GatewayCall::Order { order: alice.order("shared-order-key-01", buy(1), desk.now()), cash_only: false }).await.is_ok());
    assert_eq!(desk.call(&b, GatewayCall::Order { order: bob.order("shared-order-key-01", buy(1), desk.now()), cash_only: false }).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000802").unwrap(), duplicate: false });
    assert_eq!(desk.call(&b, GatewayCall::Order { order: alice.order("other-order-key-01", buy(1), desk.now()), cash_only: false }).await.unwrap_err().code, GatewayErrorCode::BadSignature);
    assert_eq!(desk.cell.lock().unwrap().order_book(&a).unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_order_key_outlives_the_actor_and_an_old_switch_cannot_be_replayed() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = device.tenant(1);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    let first_switch = device.switch(true, desk.now());
    desk.call(&ctx, first_switch.clone()).await.unwrap();
    desk.kiwoom.queue("kt10000", accepted("0000900"));
    let order = device.order("survives-actor-0001", buy(1), desk.now());
    desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false }).await.unwrap();

    assert!(desk.cell.lock().unwrap().revoke(ctx.account()));
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    assert!(!desk.cell.lock().unwrap().actor(&ctx).unwrap().order_switch());
    assert_eq!(desk.call(&ctx, first_switch).await.unwrap_err().code, GatewayErrorCode::StaleSignature);
    let switches = desk.audit.records().iter().filter(|record| matches!(record.event, AuditEvent::OrderSwitch { .. })).count();
    assert_eq!(switches, 1);
    tokio::time::advance(std::time::Duration::from_millis(5)).await;
    desk.call(&ctx, device.switch(true, desk.now())).await.unwrap();
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order, cash_only: false }).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000900").unwrap(), duplicate: true });
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_order_dropped_while_sending_becomes_unknown_and_is_never_sent_again() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.call(&ctx, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    desk.kiwoom.hang.lock().unwrap().insert("kt10000".to_owned());
    let order = device.order("dropped-order-0001", buy(1), desk.now());
    let dropped = tokio::time::timeout(std::time::Duration::from_secs(5), desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false })).await;
    assert!(dropped.is_err());
    assert_eq!(desk.cell.lock().unwrap().order_book(&ctx).unwrap().settled(&IdempotencyKey::parse("dropped-order-0001").unwrap()), Some(true));
    desk.kiwoom.hang.lock().unwrap().clear();
    let error = desk.call(&ctx, GatewayCall::Order { order, cash_only: false }).await.unwrap_err();
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::Unknown, true));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_unclear_broker_answer_is_unknown_not_refused() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("kt10000", (502, None, "<html>bad gateway</html>".to_owned()));
    let error = desk.call(&ctx, GatewayCall::Order { order: device.order("unclear-order-0001", buy(1), desk.now()), cash_only: false }).await.unwrap_err();
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::Unknown, true));
    assert!(desk.audit.records().iter().any(|record| matches!(&record.event, AuditEvent::OrderResult { result: OrderAuditResult::Unknown, .. })));
}

#[tokio::test(start_paused = true)]
async fn with_two_unverified_kis_keys_an_order_waits_for_a_verified_one() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kis, "one"), key(Broker::Kis, "two")]).await;
    let sell = OrderCommand::Place { target: kis_target("1234567801"), symbol: symbol("000660"), side: OrderSide::Sell, venue: OrderVenue::Krx, price: OrderPrice::Market, quantity: 1 };
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: device.order("two-kis-keys-0001", sell, desk.now()), cash_only: false }).await.unwrap_err().code, GatewayErrorCode::UnknownBrokerAccount);
    assert!(desk.kis.sent.lock().unwrap().iter().all(|sent| sent.body.is_none() || sent.path.starts_with("/oauth2")));
}

#[tokio::test(start_paused = true)]
async fn a_cash_only_buy_over_the_cash_orderable_quantity_never_reaches_the_broker() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let power = |quantity: &str| (200, Some("N".to_owned()), ok(serde_json::json!({ "aplc_rt": "100.00", "min_ord_alow_amt": "213000", "min_ord_alowq": quantity, "entr": "213000", "uncla": "0" })));
    desk.kiwoom.queue("kt00011", power("2"));
    let over = device.order("order-key-000000060", buy(3), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: over, cash_only: true }).await.unwrap_err().code, GatewayErrorCode::OverCashLimit);
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    assert_eq!(intents(&desk), 0);

    desk.kiwoom.queue("kt00011", power("3"));
    desk.kiwoom.queue("kt10000", accepted("0000610"));
    let within = device.order("order-key-000000061", buy(3), desk.now());
    assert!(matches!(desk.call(&ctx, GatewayCall::Order { order: within, cash_only: true }).await.unwrap(), GatewayReply::OrderAccepted { .. }));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_cash_only_retry_of_an_accepted_buy_answers_from_the_book_without_rechecking_cash() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let power = |quantity: &str| (200, Some("N".to_owned()), ok(serde_json::json!({ "aplc_rt": "100.00", "min_ord_alow_amt": "213000", "min_ord_alowq": quantity, "entr": "213000", "uncla": "0" })));
    desk.kiwoom.queue("kt00011", power("3"));
    desk.kiwoom.queue("kt10000", accepted("0000620"));
    let order = device.order("order-key-000000062", buy(3), desk.now());
    assert!(matches!(desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: true }).await.unwrap(), GatewayReply::OrderAccepted { duplicate: false, .. }));
    desk.kiwoom.queue("kt00011", power("0"));
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order, cash_only: true }).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000620").unwrap(), duplicate: true });
    assert_eq!(desk.kiwoom.sent("kt00011").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_cash_only_order_with_a_bad_signature_or_the_switch_off_never_reads_buying_power() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let mut forged = device.order("order-key-000000063", buy(1), desk.now());
    forged.signature = Device::new().sign(&forged.signing_input());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: forged, cash_only: true }).await.unwrap_err().code, GatewayErrorCode::BadSignature);
    assert_eq!(desk.call(&ctx, device.switch(false, desk.now() + 1)).await.unwrap(), GatewayReply::OrderSwitch { enabled: false });
    let off = device.order("order-key-000000064", buy(1), desk.now());
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: off, cash_only: true }).await.unwrap_err().code, GatewayErrorCode::OrderSwitchOff);
    assert!(desk.kiwoom.sent("kt00011").is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_cash_only_buy_amend_checks_the_raise_against_the_live_open_order() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    let open = || (200, None, ok(serde_json::json!({ "oso": [{ "acnt_no": ACCOUNT, "ord_no": "0000555", "stk_cd": "005930", "ord_qty": "10", "ord_pric": "60000", "oso_qty": "10", "io_tp_nm": "+매수", "trde_tp": "보통", "tm": "090000", "stex_tp": "1", "stex_tp_txt": "KRX", "sor_yn": "N" }] })));
    let power = |won: &str| (200, Some("N".to_owned()), ok(serde_json::json!({ "aplc_rt": "100.00", "min_ord_alow_amt": won, "min_ord_alowq": "0", "entr": won, "uncla": "0" })));
    let amend = |price: u32| OrderCommand::Amend { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: OrderNo::parse("0000555").unwrap(), price: OrderPrice::Limit { price }, quantity: 10 };
    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("kt00011", power("89999"));
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000065", amend(69_000), desk.now()), cash_only: true }).await.unwrap_err().code, GatewayErrorCode::OverCashLimit);
    assert!(desk.kiwoom.sent("kt10002").is_empty());

    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("kt00011", power("90000"));
    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("kt10002", accepted("0000556"));
    assert_eq!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000066", amend(69_000), desk.now()), cash_only: true }).await.map(|_| ()), Ok(()));

    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("ka10075", open());
    desk.kiwoom.queue("kt10002", accepted("0000557"));
    assert!(desk.call(&ctx, GatewayCall::Order { order: device.order("order-key-000000067", amend(59_000), desk.now()), cash_only: true }).await.is_ok());
    assert_eq!(desk.kiwoom.sent("kt00011").len(), 2);
    assert_eq!(desk.kiwoom.sent("kt10002").len(), 2);
}

const MAINTENANCE_PAGE: &str = "<html><body>서비스 점검 중입니다</body></html>";

fn maintenance() -> Reply {
    (200, None, MAINTENANCE_PAGE.to_owned())
}

#[tokio::test(start_paused = true)]
async fn during_a_maintenance_window_an_order_is_refused_before_it_is_sent() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", maintenance());
    let read = desk.call(&ctx, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap_err();
    assert_eq!(read.code, GatewayErrorCode::BrokerUnavailable);
    let reopens_at = read.retry_at_ms.unwrap();

    let order = device.order("maintenance-order-01", buy(1), desk.now());
    let refused = desk.call(&ctx, GatewayCall::Order { order: order.clone(), cash_only: false }).await.unwrap_err();
    assert_eq!((refused.code, refused.retry_at_ms, refused.manual_action_required), (GatewayErrorCode::BrokerUnavailable, Some(reopens_at), false));
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    assert_eq!(intents(&desk), 0);

    tokio::time::advance(std::time::Duration::from_secs(31)).await;
    desk.kiwoom.queue("kt10000", accepted("0000500"));
    let retry = device.order("maintenance-order-01", buy(1), desk.now());
    assert!(desk.call(&ctx, GatewayCall::Order { order: retry, cash_only: false }).await.is_ok());
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_page_after_sending_stays_unknown_and_closes_the_gate_for_the_next_order() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.call(&ctx, GatewayCall::Balance { target: kiwoom_target(ACCOUNT) }).await.unwrap();
    desk.kiwoom.queue("kt10000", maintenance());
    let sent = desk.call(&ctx, GatewayCall::Order { order: device.order("maintenance-order-02", buy(1), desk.now()), cash_only: false }).await.unwrap_err();
    assert_eq!((sent.code, sent.manual_action_required), (GatewayErrorCode::Unknown, true));
    let next = desk.call(&ctx, GatewayCall::Order { order: device.order("maintenance-order-03", buy(1), desk.now()), cash_only: false }).await.unwrap_err();
    assert_eq!((next.code, next.manual_action_required), (GatewayErrorCode::BrokerUnavailable, false));
    assert!(next.retry_at_ms.is_some());
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_unreachable_account_lookup_is_not_reported_as_an_unknown_account() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", (503, None, "<html>Service Unavailable</html>".to_owned()));
    let error = desk.call(&ctx, GatewayCall::Order { order: device.order("maintenance-order-04", buy(1), desk.now()), cash_only: false }).await.unwrap_err();
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::BrokerUnavailable, false));
    assert!(error.retry_at_ms.is_some());
    assert!(desk.kiwoom.sent("kt10000").is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_page_on_the_account_lookup_before_the_first_send_does_not_pin_the_idempotency_key() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", maintenance());
    let first = desk.call(&ctx, GatewayCall::Order { order: device.order("maintenance-order-05", buy(1), desk.now()), cash_only: false }).await.unwrap_err();
    assert_eq!((first.code, first.manual_action_required), (GatewayErrorCode::BrokerUnavailable, false));
    let reopens_at = first.retry_at_ms.unwrap();
    assert!(desk.kiwoom.sent("kt10000").is_empty());

    tokio::time::advance(std::time::Duration::from_secs(31)).await;
    assert!(desk.now() >= reopens_at);
    desk.kiwoom.queue("kt10000", accepted("0000501"));
    let retry = desk.call(&ctx, GatewayCall::Order { order: device.order("maintenance-order-05", buy(1), desk.now()), cash_only: false }).await.unwrap();
    assert!(matches!(retry, GatewayReply::OrderAccepted { duplicate: false, .. }));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_account_lookup_that_cannot_be_read_before_the_first_send_does_not_pin_the_idempotency_key() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw")]).await;
    desk.kiwoom.queue("ka00001", (200, None, ok(serde_json::json!({}))));
    let first = desk.call(&ctx, GatewayCall::Order { order: device.order("unreadable-order-01", buy(1), desk.now()), cash_only: false }).await.unwrap_err();
    assert_eq!((first.code, first.retry_at_ms, first.manual_action_required), (GatewayErrorCode::BrokerUnavailable, None, false));
    assert!(desk.kiwoom.sent("kt10000").is_empty());

    desk.kiwoom.queue("kt10000", accepted("0000502"));
    let retry = desk.call(&ctx, GatewayCall::Order { order: device.order("unreadable-order-01", buy(1), desk.now()), cash_only: false }).await.unwrap();
    assert!(matches!(retry, GatewayReply::OrderAccepted { duplicate: false, .. }));
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}
