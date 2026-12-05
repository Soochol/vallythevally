mod common;

use std::io::Write;

use std::sync::Arc;

use broker_gw::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::device::{DevicePublicKey, DeviceSignature};
use contract::gateway::{GatewayCall, GatewayReply, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue, SignedOrder, SignedOrderSwitch};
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

async fn ready(desk: &Desk, device: &Device, account: u8, keys: Vec<contract::envelope::BrokerKey>) -> TenantCtx {
    let ctx = device.tenant(account);
    desk.connect(&ctx, keys).await;
    assert_eq!(desk.call(&ctx, device.switch(true, desk.now())).await.unwrap(), GatewayReply::OrderSwitch { enabled: true });
    ctx
}

#[derive(Clone, Default)]
struct Captured(Arc<std::sync::Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test(start_paused = true)]
async fn order_logs_and_audit_records_never_show_synthetic_keys_or_tokens() {
    let captured = Captured::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(move || writer.clone()).finish();
    let _default = tracing::subscriber::set_default(subscriber);

    let desk = Desk::new(Arc::new(NoAccountSocket));
    let device = Device::new();
    let ctx = ready(&desk, &device, 1, vec![key(Broker::Kiwoom, "kw"), key(Broker::Kis, "ks")]).await;
    desk.kiwoom.queue("kt10000", (429, None, RATE_LIMITED.to_owned()));
    desk.kiwoom.queue("kt10000", (200, None, ok(serde_json::json!({ "ord_no": "not-a-number" }))));
    let _ = desk.call(&ctx, GatewayCall::Order { order: device.order("log-order-key-0001", buy(1), desk.now()), cash_only: false }).await;
    desk.audit.refuse(true);
    let other_account = OrderCommand::Place { target: kis_target("1234567801"), symbol: symbol("005930"), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 71_000 }, quantity: 1 };
    let _ = desk.call(&ctx, GatewayCall::Order { order: device.order("log-order-key-0002", other_account, desk.now()), cash_only: false }).await;

    let logs = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("주문이 한도 초과로 거절되어") && logs.contains("주문번호를 읽지 못했다") && logs.contains("주문 의도 감사 기록을 남기지 못해"), "{logs}");
    let audit = serde_json::to_string(&desk.audit.records()).unwrap();
    for text in [&logs, &audit] {
        assert!(!text.contains("SYNTH-"), "{text}");
    }
}
