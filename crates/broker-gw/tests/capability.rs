mod common;

use std::sync::Arc;

use broker_gw::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::audit::AuditEvent;
use contract::broker_profile::{AmendRule, FillNotice, PriceKind, PriceKinds, TradingCapabilities, VenueSet};
use contract::device::{DevicePublicKey, DeviceSignature};
use contract::gateway::{GatewayCall, GatewayErrorCode, GatewayOutcome, GatewayReply, GatewayRequest, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, RequestId, SignedOrder, SignedOrderSwitch};
use contract::secret::SecretText;
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};

struct LimitedPort<'a> {
    inner: &'a Transports,
    capabilities: TradingCapabilities,
}

impl AccountPort for LimitedPort<'_> {
    fn trading_capabilities(&self, _broker: Broker) -> TradingCapabilities {
        self.capabilities
    }

    async fn kiwoom_call(&self, tr: server::trading::TradingApiId, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        self.inner.kiwoom_call(tr, token, body, next).await
    }
}

fn krx_limit_only() -> TradingCapabilities {
    TradingCapabilities { prices: PriceKinds::of(&[PriceKind::Limit]), venues: VenueSet::of(&[OrderVenue::Krx]), amend: AmendRule::None, partial_cancel: false, credit: false, fill_notice: FillNotice::Polling }
}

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

    fn switch_on(&self, signed_at_ms: i64) -> GatewayCall {
        GatewayCall::OrderSwitch { switch: SignedOrderSwitch { device_key: self.public_key(), enabled: true, signed_at_ms, signature: self.sign(&SignedOrderSwitch::signing_input(true, signed_at_ms)) } }
    }

    fn order(&self, key: &str, command: OrderCommand, signed_at_ms: i64) -> GatewayCall {
        let mut order = SignedOrder { device_key: self.public_key(), command, idempotency_key: IdempotencyKey::parse(key).unwrap(), signed_at_ms, signature: DeviceSignature::from_bytes([0; 64]) };
        order.signature = self.sign(&order.signing_input());
        GatewayCall::Order { order, cash_only: false }
    }
}

async fn call(desk: &Desk, port: &LimitedPort<'_>, ctx: &TenantCtx, call: GatewayCall) -> Result<GatewayReply, contract::gateway::GatewayError> {
    let now = || desk.now();
    match handle(&desk.cell, port, &desk.socket, &desk.audit, ctx, GatewayRequest { id: RequestId(1), call }, &now).await.outcome {
        GatewayOutcome::Ok { reply } => Ok(reply),
        GatewayOutcome::Err { error } => Err(error),
    }
}

fn place(venue: OrderVenue, price: OrderPrice) -> OrderCommand {
    OrderCommand::Place { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), side: OrderSide::Buy, venue, price, quantity: 1 }
}

fn accepted() -> (u16, Option<String>, String) {
    (200, None, ok(serde_json::json!({ "ord_no": "0000501", "dmst_stex_tp": "KRX" })))
}

async fn ready(desk: &Desk, port: &LimitedPort<'_>, device: &Device) -> TenantCtx {
    let ctx = tenant_with_device(1, device.public_key().fingerprint(), CELL);
    desk.connect(&ctx, vec![key(Broker::Kiwoom, "kw")]).await;
    call(desk, port, &ctx, device.switch_on(desk.now())).await.unwrap();
    ctx
}

#[tokio::test(start_paused = true)]
async fn an_order_outside_the_account_capability_set_never_reaches_the_broker_or_the_audit() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let port = LimitedPort { inner: &desk.transports, capabilities: krx_limit_only() };
    let device = Device::new();
    let ctx = ready(&desk, &port, &device).await;
    for (index, command) in [place(OrderVenue::Krx, OrderPrice::Market), place(OrderVenue::Krx, OrderPrice::BestLimit), place(OrderVenue::Sor, OrderPrice::Limit { price: 71_000 }), place(OrderVenue::Nxt, OrderPrice::Limit { price: 71_000 })].into_iter().enumerate() {
        let order = device.order(&format!("order-key-00000010{index}"), command, desk.now());
        assert_eq!(call(&desk, &port, &ctx, order).await.unwrap_err().code, GatewayErrorCode::Unsupported);
    }
    assert!(desk.kiwoom.sent("kt10000").is_empty());
    assert!(desk.audit.records().iter().all(|record| !matches!(record.event, AuditEvent::OrderIntent { .. } | AuditEvent::OrderResult { .. })));
}

#[tokio::test(start_paused = true)]
async fn a_refused_order_leaves_no_trace_so_the_same_key_can_send_an_allowed_command() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let port = LimitedPort { inner: &desk.transports, capabilities: krx_limit_only() };
    let device = Device::new();
    let ctx = ready(&desk, &port, &device).await;
    let refused = device.order("order-key-000000200", place(OrderVenue::Krx, OrderPrice::Market), desk.now());
    assert_eq!(call(&desk, &port, &ctx, refused).await.unwrap_err().code, GatewayErrorCode::Unsupported);
    desk.kiwoom.queue("kt10000", accepted());
    let allowed = device.order("order-key-000000200", place(OrderVenue::Krx, OrderPrice::Limit { price: 71_000 }), desk.now());
    assert_eq!(call(&desk, &port, &ctx, allowed).await.unwrap(), GatewayReply::OrderAccepted { order_no: OrderNo::parse("0000501").unwrap(), duplicate: false });
    assert_eq!(desk.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn amend_without_a_rule_and_a_partial_cancel_without_the_flag_are_refused_before_any_lookup() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let port = LimitedPort { inner: &desk.transports, capabilities: krx_limit_only() };
    let device = Device::new();
    let ctx = ready(&desk, &port, &device).await;
    let original = OrderNo::parse("0000100").unwrap();
    let amend = OrderCommand::Amend { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: original.clone(), price: OrderPrice::Limit { price: 70_000 }, quantity: 1 };
    let partial = OrderCommand::Cancel { target: kiwoom_target(ACCOUNT), symbol: symbol("005930"), original_order_no: original, quantity: Some(1) };
    for (index, command) in [amend, partial].into_iter().enumerate() {
        let order = device.order(&format!("order-key-00000030{index}"), command, desk.now());
        assert_eq!(call(&desk, &port, &ctx, order).await.unwrap_err().code, GatewayErrorCode::Unsupported);
    }
    assert!(desk.kiwoom.sent("ka10075").is_empty() && desk.kiwoom.sent("kt10002").is_empty() && desk.kiwoom.sent("kt10003").is_empty());
}

#[tokio::test(start_paused = true)]
async fn accounts_carry_the_capability_set_the_port_reports() {
    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let limited = LimitedPort { inner: &desk.transports, capabilities: krx_limit_only() };
    let ctx = ready(&desk, &limited, &device).await;
    let GatewayReply::Accounts { items, .. } = call(&desk, &limited, &ctx, GatewayCall::Accounts).await.unwrap() else { panic!() };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].capabilities, krx_limit_only());
    let GatewayReply::Accounts { items, .. } = desk.call(&ctx, GatewayCall::Accounts).await.unwrap() else { panic!() };
    assert_eq!(items[0].capabilities, Broker::Kiwoom.profile().trading);
}
