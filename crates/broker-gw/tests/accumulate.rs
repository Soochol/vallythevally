mod common;

use std::sync::Arc;
use std::time::Duration;

use broker_gw::*;
use common::synthetic::*;
use common::*;
use contract::Broker;
use contract::accumulate::{AccumulateBasis, AccumulateCycle, AccumulateOrderKind, AccumulatePlan, AccumulateRule, AccumulateRuleId, AccumulateRunReply, AccumulateRunRequest, AccumulateSkip, LeaseBundle, SignedAccumulateRule};
use contract::audit::AuditEvent;
use contract::device::{DevicePublicKey, DeviceSignature};
use contract::envelope::{BrokerKey, EnvelopeNonce, GatewayKeyCertificate, HPKE_ENC_BYTES, RecipientKeyId, RootSignature, SealPurpose, SealedEnvelope};
use contract::gateway::{OrderNo, OrderPrice, OrderVenue};
use contract::ticket::AccountId;
use hpke::aead::AesGcm256;
use hpke::kdf::HkdfSha256;
use hpke::kem::DhP256HkdfSha256;
use hpke::{Deserializable, Kem, OpModeS, Serializable};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};

const ACCOUNT_ID: AccountId = AccountId::from_bytes([7; 16]);
const TOKEN: &str = "internal-token-for-tests";
const RUN_DATE: &str = "20261118";

struct Fixed;

impl Now for Fixed {
    fn now_ms(&self) -> i64 {
        NOW_MS
    }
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

    fn signed(&self, rule: AccumulateRule) -> SignedAccumulateRule {
        let signature = self.pair.sign(&self.rng, rule.signing_input(NOW_MS - 1_000).as_bytes()).unwrap();
        SignedAccumulateRule { rule, device_key: self.public_key().fingerprint(), signed_at_ms: NOW_MS - 1_000, signature: DeviceSignature::from_bytes(signature.as_ref().try_into().unwrap()) }
    }
}

fn rule(won: u64, cap: Option<u64>) -> AccumulateRule {
    AccumulateRule {
        id: AccumulateRuleId::parse("rule-0001").unwrap(),
        target: kiwoom_target(ACCOUNT),
        symbol: symbol("005930"),
        basis: AccumulateBasis::Amount { won },
        cycle: AccumulateCycle::Daily,
        at_minute: 9 * 60 + 30,
        order_kind: AccumulateOrderKind::LimitCurrent,
        price_cap_won: cap,
        expires_at_ms: NOW_MS + 86_400_000,
    }
}

fn plan(quantity: u32, price: u32) -> AccumulatePlan {
    AccumulatePlan { quantity, price: OrderPrice::Limit { price }, reference_price_won: u64::from(price), venue: OrderVenue::Krx }
}

fn lease(to: &GatewayKey, device: &Device, keys: Vec<BrokerKey>, order_allowed: bool, expires_at: i64) -> String {
    let public = <DhP256HkdfSha256 as Kem>::PublicKey::from_bytes(to.public_key().as_bytes()).unwrap();
    let mut envelope = SealedEnvelope { purpose: SealPurpose::LeaseToGateway, recipient: to.recipient(), expires_at, nonce: EnvelopeNonce::from_bytes([5; 16]), enc: [0; HPKE_ENC_BYTES], ciphertext: Vec::new() };
    let aad = envelope.aad(ACCOUNT_ID, device.public_key().fingerprint());
    let plaintext = serde_json::to_vec(&LeaseBundle { keys, order_allowed }).unwrap();
    let (encapped, ciphertext) = hpke::single_shot_seal::<AesGcm256, HkdfSha256, DhP256HkdfSha256>(&OpModeS::Base, &public, SealPurpose::LeaseToGateway.hpke_info(), &plaintext, &aad).unwrap();
    envelope.enc.copy_from_slice(&encapped.to_bytes());
    envelope.ciphertext = ciphertext;
    envelope.to_base64url().unwrap()
}

fn certificate(key: &GatewayKey) -> GatewayKeyCertificate {
    GatewayKeyCertificate { recipient: key.recipient(), public_key: key.public_key(), not_after: NOW_SECS + 86_400, signature: RootSignature::from_bytes([0; 64]) }
}

struct Setup {
    gateway: Gateway<MemoryLeases, Transports, Fixed>,
    kiwoom: Arc<SyntheticKiwoom>,
    audit: Arc<MemoryAudit>,
    lease_key: GatewayKey,
}

fn setup() -> Setup {
    setup_sharing(Arc::new(MemoryAudit::default()))
}

fn setup_sharing(audit: Arc<MemoryAudit>) -> Setup {
    let kiwoom = Arc::new(SyntheticKiwoom::default());
    let transports = Transports { kiwoom: kiwoom.clone(), kis: Arc::new(SyntheticKis::default()) };
    let connect_key = GatewayKey::derive(RecipientKeyId(9), &[30; 32]);
    let config = GatewayConfig { app_origin: "https://tikk.example".to_owned(), vault_origin: "https://vault.tikk.example".to_owned(), ticket_key: signer().public_key(), certificate: certificate(&connect_key), egress_ips: Vec::new() };
    let cell = Cell::new(CellConfig::new(CELL), MemoryLeases::default(), gateway_secret());
    let gateway = Gateway::new(cell, transports, connect_key, config, Fixed)
        .with_audit(audit.clone())
        .with_lease_runner(LeaseRunner { key: GatewayKey::derive(RecipientKeyId(77), &[61; 32]), certificate: certificate(&GatewayKey::derive(RecipientKeyId(77), &[61; 32])), internal_token: contract::secret::SecretText::new(TOKEN.to_owned()) });
    Setup { gateway, kiwoom, audit, lease_key: GatewayKey::derive(RecipientKeyId(77), &[61; 32]) }
}

fn request(setup: &Setup, device: &Device, signed: SignedAccumulateRule, plan: AccumulatePlan, order_allowed: bool) -> AccumulateRunRequest {
    AccumulateRunRequest { account: ACCOUNT_ID, cell: CELL, device_key: device.public_key(), lease: lease(&setup.lease_key, device, vec![key(Broker::Kiwoom, "kw")], order_allowed, NOW_SECS + 30 * 86_400), rule: signed, plan, run_date: RUN_DATE.to_owned() }
}

fn accepted(order_no: &str) -> Reply {
    (200, None, ok(serde_json::json!({ "ord_no": order_no, "dmst_stex_tp": "KRX" })))
}

#[tokio::test(start_paused = true)]
async fn a_signed_rule_with_a_lease_places_one_order_per_run_date_without_a_browser() {
    let setup = setup();
    let device = Device::new();
    setup.kiwoom.queue("kt10000", accepted("0000777"));
    let run = request(&setup, &device, device.signed(rule(150_000, Some(80_000))), plan(2, 71_000), true);
    assert_eq!(setup.gateway.run_accumulate(&run).await, Some(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }));
    assert_eq!(setup.gateway.run_accumulate(&run).await, Some(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: true }));
    let sent = setup.kiwoom.sent("kt10000");
    assert_eq!(sent.len(), 1);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[0].body).unwrap(), serde_json::json!({ "dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "2", "ord_uv": "71000", "trde_tp": "0" }));
    let intents: Vec<_> = setup.audit.records().into_iter().filter(|record| matches!(record.event, AuditEvent::OrderIntent { .. })).collect();
    assert_eq!(intents.len(), 1);
    assert_eq!(intents[0].device_key, Some(device.public_key().fingerprint()));
    let cell = setup.gateway.cell.lock().unwrap();
    assert_eq!(cell.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn runs_outside_the_signed_rule_or_without_a_lease_never_reach_the_broker() {
    let setup = setup();
    let device = Device::new();
    let stranger = Device::new();
    let good = device.signed(rule(150_000, Some(80_000)));
    let mut raised = good.clone();
    raised.rule.basis = AccumulateBasis::Amount { won: 9_000_000 };
    let expired = device.signed(AccumulateRule { expires_at_ms: NOW_MS - 1, ..rule(150_000, None) });
    let mut no_lease = request(&setup, &device, good.clone(), plan(1, 71_000), true);
    no_lease.lease = "not-an-envelope".to_owned();
    let mut foreign_lease = request(&setup, &device, good.clone(), plan(1, 71_000), true);
    foreign_lease.lease = lease(&setup.lease_key, &stranger, vec![key(Broker::Kiwoom, "kw")], true, NOW_SECS + 86_400);
    let mut stranger_rule = request(&setup, &stranger, stranger.signed(rule(150_000, None)), plan(1, 71_000), true);
    stranger_rule.lease = lease(&setup.lease_key, &device, vec![key(Broker::Kiwoom, "kw")], true, NOW_SECS + 86_400);
    let cases = [
        (request(&setup, &device, good.clone(), plan(3, 71_000), true), AccumulateSkip::OutOfRange),
        (request(&setup, &device, good.clone(), plan(1, 81_000), true), AccumulateSkip::OutOfRange),
        (request(&setup, &device, good.clone(), AccumulatePlan { price: OrderPrice::Market, ..plan(1, 71_000) }, true), AccumulateSkip::OutOfRange),
        (request(&setup, &device, raised, plan(1, 71_000), true), AccumulateSkip::BadRule),
        (request(&setup, &device, expired, plan(1, 71_000), true), AccumulateSkip::RuleExpired),
        (no_lease, AccumulateSkip::NoLease),
        (foreign_lease, AccumulateSkip::NoLease),
        (stranger_rule, AccumulateSkip::NoLease),
        (request(&setup, &device, good, plan(1, 71_000), false), AccumulateSkip::OrderSwitchOff),
    ];
    for (run, reason) in cases {
        assert_eq!(setup.gateway.run_accumulate(&run).await, Some(AccumulateRunReply::Skipped { reason }), "{reason:?}");
    }
    assert!(setup.kiwoom.sent("kt10000").is_empty());
    assert!(!setup.audit.records().iter().any(|record| matches!(record.event, AuditEvent::OrderIntent { .. })));
}

#[tokio::test]
async fn the_internal_run_route_needs_the_internal_token_and_a_lease_runner() {
    let setup = setup();
    let gateway = Arc::new(setup.gateway);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, router(gateway)).await.unwrap() });
    let device = Device::new();
    let run = AccumulateRunRequest { account: ACCOUNT_ID, cell: CELL, device_key: device.public_key(), lease: "x".to_owned(), rule: device.signed(rule(150_000, None)), plan: plan(1, 71_000), run_date: RUN_DATE.to_owned() };
    let http = reqwest::Client::new();
    let post = |token: &'static str| http.post(format!("{base}/internal/v1/accumulate/run")).header("Authorization", format!("Bearer {token}")).json(&run).send();
    assert_eq!(post("wrong-token").await.unwrap().status(), 401);
    let reply: AccumulateRunReply = post(TOKEN).await.unwrap().json().await.unwrap();
    assert_eq!(reply, AccumulateRunReply::Skipped { reason: AccumulateSkip::NoLease });
    let revoke = |token: &'static str| http.post(format!("{base}/internal/v1/revoke")).header("Authorization", format!("Bearer {token}")).json(&serde_json::json!({ "account": ACCOUNT_ID })).send();
    assert_eq!(revoke("wrong-token").await.unwrap().status(), 401);
    assert_eq!(revoke(TOKEN).await.unwrap().status(), 204);
    let lease_key = http.get(format!("{base}/v1/gateway-lease-key")).send().await.unwrap();
    assert_eq!(lease_key.headers()["access-control-allow-origin"], "https://vault.tikk.example");
    assert_eq!(lease_key.json::<GatewayKeyCertificate>().await.unwrap().recipient, RecipientKeyId(77));

    let transports = Transports { kiwoom: Arc::new(SyntheticKiwoom::default()), kis: Arc::new(SyntheticKis::default()) };
    let plain = Gateway::new(Cell::new(CellConfig::new(CELL), MemoryLeases::default(), gateway_secret()), transports, GatewayKey::derive(RecipientKeyId(9), &[30; 32]), GatewayConfig { app_origin: String::new(), vault_origin: String::new(), ticket_key: signer().public_key(), certificate: certificate(&GatewayKey::derive(RecipientKeyId(9), &[30; 32])), egress_ips: Vec::new() }, Fixed);
    assert_eq!(plain.run_accumulate(&run).await, None);
}

fn rule_named(id: &str) -> AccumulateRule {
    AccumulateRule { id: AccumulateRuleId::parse(id).unwrap(), ..rule(150_000, Some(80_000)) }
}

#[tokio::test(start_paused = true)]
async fn each_run_follows_its_own_lease_order_permission_not_the_actor_left_from_an_earlier_run() {
    let first = setup();
    let device = Device::new();
    first.kiwoom.queue("kt10000", accepted("0000701"));
    let allowed = request(&first, &device, device.signed(rule_named("rule-0001")), plan(2, 71_000), true);
    assert!(matches!(first.gateway.run_accumulate(&allowed).await, Some(AccumulateRunReply::Accepted { .. })));
    let refused = request(&first, &device, device.signed(rule_named("rule-0002")), plan(2, 71_000), false);
    assert_eq!(first.gateway.run_accumulate(&refused).await, Some(AccumulateRunReply::Skipped { reason: AccumulateSkip::OrderSwitchOff }), "주문을 허용하지 않은 임대는 켜진 Actor가 남아 있어도 주문하지 않는다");
    assert_eq!(first.kiwoom.sent("kt10000").len(), 1);

    let fresh = setup();
    fresh.kiwoom.queue("kt10000", accepted("0000702"));
    let off = request(&fresh, &device, device.signed(rule_named("rule-0003")), plan(2, 71_000), false);
    assert_eq!(fresh.gateway.run_accumulate(&off).await, Some(AccumulateRunReply::Skipped { reason: AccumulateSkip::OrderSwitchOff }));
    let on = request(&fresh, &device, device.signed(rule_named("rule-0004")), plan(2, 71_000), true);
    assert!(matches!(fresh.gateway.run_accumulate(&on).await, Some(AccumulateRunReply::Accepted { .. })), "꺼진 Actor가 남아 있어도 주문을 허용한 임대는 주문한다");
    assert_eq!(fresh.kiwoom.sent("kt10000").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_best_limit_rule_sends_the_brokers_best_limit_order_type() {
    let setup = setup();
    let device = Device::new();
    setup.kiwoom.queue("kt10000", accepted("0000703"));
    let best = AccumulateRule { order_kind: AccumulateOrderKind::BestLimit, ..rule_named("rule-0005") };
    let plan = AccumulatePlan { quantity: 2, price: OrderPrice::BestLimit, reference_price_won: 71_000, venue: OrderVenue::Krx };
    assert!(matches!(setup.gateway.run_accumulate(&request(&setup, &device, device.signed(best), plan, true)).await, Some(AccumulateRunReply::Accepted { .. })));
    let body: serde_json::Value = serde_json::from_str(&setup.kiwoom.sent("kt10000")[0].body).unwrap();
    assert_eq!((body["trde_tp"].as_str(), body["ord_uv"].as_str()), (Some("6"), Some("")));
}

#[tokio::test(start_paused = true)]
async fn a_lease_run_never_turns_on_the_manual_order_switch_and_brings_the_actor_to_the_leases_keys() {
    let setup = setup();
    let device = Device::new();
    setup.kiwoom.queue("kt10000", accepted("0000711"));
    let first = request(&setup, &device, device.signed(rule_named("rule-0001")), plan(2, 71_000), true);
    assert!(matches!(setup.gateway.run_accumulate(&first).await, Some(AccumulateRunReply::Accepted { .. })));
    let ctx = tenant_with_device(7, device.public_key().fingerprint(), CELL);
    {
        let cell = setup.gateway.cell.lock().unwrap();
        let actor = cell.actor(&ctx).unwrap();
        assert!(!actor.order_switch(), "임대 주문 허용은 브라우저의 수동 주문 스위치를 켜지 않는다");
        assert_eq!(actor.fingerprints(), vec![key(Broker::Kiwoom, "kw").fingerprint()]);
    }

    setup.kiwoom.queue("kt10000", accepted("0000712"));
    let renewed_keys = lease(&setup.lease_key, &device, vec![key(Broker::Kiwoom, "kw-renewed")], true, NOW_SECS + 30 * 86_400);
    let second = AccumulateRunRequest { lease: renewed_keys, ..request(&setup, &device, device.signed(rule_named("rule-0002")), plan(2, 71_000), true) };
    assert!(matches!(setup.gateway.run_accumulate(&second).await, Some(AccumulateRunReply::Accepted { .. })));
    let cell = setup.gateway.cell.lock().unwrap();
    let actor = cell.actor(&ctx).unwrap();
    assert_eq!(actor.fingerprints(), vec![key(Broker::Kiwoom, "kw-renewed").fingerprint()], "갱신된 임대 키로 Actor를 다시 묶는다");
    assert_eq!(actor.lease(), contract::gateway::LeaseUntil::MarketClose);
    assert!(!actor.order_switch());
}

#[tokio::test(start_paused = true)]
async fn a_run_resent_after_the_cell_restarts_mid_order_is_not_sent_to_the_broker_again() {
    let audit = Arc::new(MemoryAudit::default());
    let device = Device::new();
    let first = setup_sharing(audit.clone());
    let run = request(&first, &device, device.signed(rule(150_000, Some(80_000))), plan(2, 71_000), true);
    first.kiwoom.hang.lock().unwrap().insert("kt10000".to_owned());
    assert!(tokio::time::timeout(Duration::from_secs(5), first.gateway.run_accumulate(&run)).await.is_err());
    assert_eq!(first.kiwoom.sent("kt10000").len(), 1);
    drop(first);

    let second = setup_sharing(audit);
    second.kiwoom.queue("kt10000", accepted("0000778"));
    let resent = second.gateway.run_accumulate(&run).await;
    assert!(second.kiwoom.sent("kt10000").is_empty());
    assert!(matches!(resent, Some(AccumulateRunReply::Refused { .. })), "{resent:?}");
}
