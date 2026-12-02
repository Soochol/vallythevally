mod common;

use std::sync::{Arc, Mutex};

use api::accumulate::{AccumulateGateway, AccumulateMarket, AccumulateScheduler};
use api::store::StoredLease;
use common::{Browser, Device, Harness};
use contract::accumulate::{AccumulateBasis, AccumulateCycle, AccumulateLeaseView, AccumulateOrderKind, AccumulatePlan, AccumulateRule, AccumulateRuleId, AccumulateRunRecord, AccumulateRunReply, AccumulateRunRequest, AccumulateSkip, SignedAccumulateRule};
use contract::audit::{AuditEntry, AuditEvent, AuditPage};
use contract::envelope::{EnvelopeNonce, HPKE_ENC_BYTES, RecipientKeyId, SealPurpose, SealedEnvelope};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, OrderNo, OrderPrice, OrderVenue};
use contract::{Broker, SymbolCode};
use domain::{KstDate, Weekday};
use futures_util::future::BoxFuture;
use reqwest::Method;
use serde_json::json;

const MONDAY_TEN_MS: i64 = 65 * 3600 * 1000;

struct Market {
    price: Option<u64>,
}

impl AccumulateMarket for Market {
    fn is_trading_day(&self, day: KstDate) -> bool {
        !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
    }

    fn price<'a>(&'a self, _: &'a SymbolCode) -> BoxFuture<'a, Option<u64>> {
        Box::pin(async move { self.price })
    }
}

#[derive(Default)]
struct Gateway {
    seen: Mutex<Vec<AccumulateRunRequest>>,
    revoked: Mutex<Vec<contract::ticket::AccountId>>,
}

impl AccumulateGateway for Gateway {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>> {
        self.seen.lock().unwrap().push(request);
        Box::pin(async { Ok(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }) })
    }

    fn revoke(&self, account: contract::ticket::AccountId, _: contract::ticket::CellId) -> BoxFuture<'_, Result<(), String>> {
        self.revoked.lock().unwrap().push(account);
        Box::pin(async { Ok(()) })
    }
}

fn rule(now_ms: i64) -> AccumulateRule {
    AccumulateRule {
        id: AccumulateRuleId::parse("rule-0001").unwrap(),
        target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1234567890").unwrap() },
        symbol: SymbolCode::parse("005930").unwrap(),
        basis: AccumulateBasis::Amount { won: 150_000 },
        cycle: AccumulateCycle::Daily,
        at_minute: 9 * 60 + 30,
        order_kind: AccumulateOrderKind::LimitCurrent,
        price_cap_won: Some(80_000),
        expires_at_ms: now_ms + 30 * 86_400_000,
    }
}

fn lease_envelope(expires_at_secs: i64) -> String {
    SealedEnvelope { purpose: SealPurpose::LeaseToGateway, recipient: RecipientKeyId(77), expires_at: expires_at_secs, nonce: EnvelopeNonce::from_bytes([5; 16]), enc: [4; HPKE_ENC_BYTES], ciphertext: vec![1, 2, 3] }.to_base64url().unwrap()
}

async fn signed_in(harness: &Harness, device: &Device) -> Browser {
    let mut browser = harness.login("google", "alice").await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    let now = harness.now_ms();
    let rule = rule(now);
    let signed = SignedAccumulateRule { device_key: device.public_key().fingerprint(), signed_at_ms: now, signature: device.sign(&rule.signing_input(now)), rule };
    let written = browser.send(Method::PUT, "/v1/documents/accumulate_rules/rule-0001", &json!({"readVersion": 0, "body": signed}).to_string()).await;
    assert_eq!(written.status(), 200);
    browser
}

fn scheduler(harness: &Harness, price: Option<u64>, gateway: Arc<Gateway>) -> AccumulateScheduler {
    AccumulateScheduler { store: harness.store.clone(), market: Arc::new(Market { price }), gateway, clock: harness.clock.clone(), cells: harness.config.cells }
}

#[tokio::test]
async fn a_leased_rule_runs_once_on_its_trading_day_through_the_gateway_and_is_audited() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = signed_in(&harness, &device).await;
    let expires_secs = harness.now_ms() / 1000 + 10 * 86_400;
    let granted = browser.send(Method::PUT, "/v1/accumulate/lease", &json!({"envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000}).to_string()).await;
    assert_eq!(granted.status(), 200);
    let view: AccumulateLeaseView = granted.json().await.unwrap();
    assert_eq!(view.device_key, device.public_key().fingerprint());

    let gateway = Arc::new(Gateway::default());
    let runner = scheduler(&harness, Some(71_000), gateway.clone());
    harness.clock.advance_ms(MONDAY_TEN_MS - 2 * 3600 * 1000);
    assert!(runner.run_due().await.unwrap().is_empty());
    harness.clock.advance_ms(2 * 3600 * 1000);
    let recorded = runner.run_due().await.unwrap();
    assert_eq!(recorded.len(), 1);
    assert!(runner.run_due().await.unwrap().is_empty());
    let seen = gateway.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!((seen[0].plan, seen[0].device_key, seen[0].run_date.as_str()), (AccumulatePlan { quantity: 2, price: OrderPrice::Limit { price: 71_000 }, reference_price_won: 71_000, venue: OrderVenue::Krx }, device.public_key(), "20270118"));
    assert_eq!(seen[0].lease, lease_envelope(expires_secs));

    let runs: Vec<AccumulateRunRecord> = browser.get(&format!("{}/v1/accumulate/runs", browser.base)).await.json().await.unwrap();
    assert_eq!(runs.iter().map(|run| (run.rule_id.as_str().to_owned(), run.run_date.clone())).collect::<Vec<_>>(), vec![("rule-0001".to_owned(), "20270118".to_owned())]);
    let audit: AuditPage = browser.get(&format!("{}/v1/audit", browser.base)).await.json().await.unwrap();
    let events: Vec<AuditEvent> = audit.records.iter().map(|record| serde_json::from_str::<AuditEntry>(&record.entry).unwrap().event).collect();
    assert!(events.iter().any(|event| matches!(event, AuditEvent::AccumulateRun { reply: AccumulateRunReply::Accepted { .. }, .. })));
    assert!(events.iter().any(|event| matches!(event, AuditEvent::AccumulateLease { expires_at_ms: Some(_) })));
}

#[tokio::test]
async fn without_a_lease_or_a_quote_or_after_the_cutoff_a_run_is_recorded_as_skipped_without_the_gateway() {
    let harness = Harness::start().await;
    let device = Device::new();
    let _browser = signed_in(&harness, &device).await;
    let gateway = Arc::new(Gateway::default());
    harness.clock.advance_ms(MONDAY_TEN_MS);
    let recorded = scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.iter().map(|(_, run)| run.reply.clone()).collect::<Vec<_>>(), vec![AccumulateRunReply::Skipped { reason: AccumulateSkip::NoLease }]);
    harness.clock.advance_ms(24 * 3600 * 1000);
    let account = harness.store.documents_of_kind(contract::documents::DocumentKind::AccumulateRules).await.unwrap()[0].0;
    let expires_ms = harness.now_ms() + 86_400_000;
    harness.store.put_lease(account, StoredLease { device_key: device.public_key().fingerprint(), envelope: lease_envelope(expires_ms / 1000), expires_at_ms: expires_ms, granted_at_ms: harness.now_ms() }).await.unwrap();
    let recorded = scheduler(&harness, None, gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.iter().map(|(_, run)| run.reply.clone()).collect::<Vec<_>>(), vec![AccumulateRunReply::Skipped { reason: AccumulateSkip::NoQuote }]);
    harness.clock.advance_ms(24 * 3600 * 1000 + 6 * 3600 * 1000);
    let recorded = scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.iter().map(|(_, run)| run.reply.clone()).collect::<Vec<_>>(), vec![AccumulateRunReply::Skipped { reason: AccumulateSkip::Missed }]);
    assert!(gateway.seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_lease_needs_a_bound_device_key_and_an_envelope_that_matches_its_expiry_within_ninety_days() {
    let gateway = Arc::new(Gateway::default());
    let harness = Harness::start_with(common::Options { gateway: Some(gateway.clone()), ..common::Options::default() }).await;
    let mut unbound = harness.login("naver", "bob").await;
    let expires_secs = harness.now_ms() / 1000 + 86_400;
    let body = |envelope: String, expires_ms: i64| json!({"envelope": envelope, "expiresAtMs": expires_ms}).to_string();
    assert_eq!(unbound.send(Method::PUT, "/v1/accumulate/lease", &body(lease_envelope(expires_secs), expires_secs * 1000)).await.status(), 400);
    let device = Device::new();
    let mut browser = signed_in(&harness, &device).await;
    let too_long = harness.now_ms() / 1000 + 91 * 86_400;
    for refused in [body(lease_envelope(expires_secs), expires_secs * 1000 + 1), body(lease_envelope(too_long), too_long * 1000), body("nope".to_owned(), expires_secs * 1000)] {
        assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &refused).await.status(), 400, "{refused}");
    }
    assert_eq!(browser.get(&format!("{}/v1/accumulate/lease", browser.base)).await.status(), 404);
    assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &body(lease_envelope(expires_secs), expires_secs * 1000)).await.status(), 200);
    assert!(gateway.revoked.lock().unwrap().is_empty());
    assert_eq!(browser.send(Method::DELETE, "/v1/accumulate/lease", "{}").await.status(), 204);
    assert_eq!(browser.get(&format!("{}/v1/accumulate/lease", browser.base)).await.status(), 404);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 1);
    assert_eq!(browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 2);
}
