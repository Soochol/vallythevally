mod common;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use api::accumulate::{AccumulateGateway, AccumulateMarket, AccumulateScheduler, revoke_remaining_leases};
use api::settings::{ScheduledRuns, Settings};
use common::{Browser, Device, Harness};
use contract::accumulate::{AccumulateBasis, AccumulateCycle, AccumulateOrderKind, AccumulateRule, AccumulateRuleId, AccumulateRunReply, AccumulateRunRequest, SignedAccumulateRule};
use contract::audit::{AuditEntry, AuditEvent, AuditPage};
use contract::envelope::{EnvelopeNonce, HPKE_ENC_BYTES, RecipientKeyId, SealPurpose, SealedEnvelope};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, OrderNo};
use contract::ticket::{AccountId, Audience, CellId};
use contract::{Broker, SymbolCode};
use domain::{KstDate, Weekday};
use futures_util::future::BoxFuture;
use reqwest::Method;
use serde_json::json;

const MONDAY_TEN_MS: i64 = 65 * 3600 * 1000;

struct Market;

impl AccumulateMarket for Market {
    fn is_trading_day(&self, day: KstDate) -> bool {
        !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
    }

    fn price<'a>(&'a self, _: &'a SymbolCode) -> BoxFuture<'a, Option<u64>> {
        Box::pin(async { Some(71_000) })
    }
}

#[derive(Default)]
struct Gateway {
    seen: Mutex<Vec<AccumulateRunRequest>>,
    revoked: Mutex<Vec<AccountId>>,
    failing_revokes: AtomicUsize,
}

impl AccumulateGateway for Gateway {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>> {
        self.seen.lock().unwrap().push(request);
        Box::pin(async { Ok(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }) })
    }

    fn revoke(&self, account: AccountId, _: CellId) -> BoxFuture<'_, Result<(), String>> {
        self.revoked.lock().unwrap().push(account);
        let failed = self.failing_revokes.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |left| left.checked_sub(1)).is_ok();
        Box::pin(async move { if failed { Err("게이트웨이 끊김".to_owned()) } else { Ok(()) } })
    }
}

fn settings_with(extra: &[(&str, &str)]) -> Result<Settings, api::config::ConfigError> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
        ("TIKK_API_DEV_MEMORY_STORE", "1"),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
    ];
    let values: HashMap<String, String> = base.iter().chain(extra).map(|(key, value)| (key.to_string(), value.to_string())).collect();
    Settings::from_values(&values)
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

async fn leased_with_a_gateway_actor(harness: &Harness, device: &Device) -> Browser {
    let mut browser = harness.login("google", "alice").await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    let now = harness.now_ms();
    let rule = rule(now);
    let signed = SignedAccumulateRule { device_key: device.public_key().fingerprint(), signed_at_ms: now, signature: device.sign(&rule.signing_input(now)), rule };
    assert_eq!(browser.send(Method::PUT, "/v1/documents/accumulate_rules/rule-0001", &json!({"readVersion": 0, "body": signed}).to_string()).await.status(), 200);
    assert_eq!(browser.post("/v1/tickets", &device.ticket_request(Audience::Gw, now)).await.status(), 200);
    let expires_secs = now / 1000 + 30 * 86_400;
    assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &json!({"envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000}).to_string()).await.status(), 200);
    browser
}

async fn lease_status(browser: &mut Browser) -> u16 {
    let url = format!("{}/v1/accumulate/lease", browser.base);
    browser.get(&url).await.status().as_u16()
}

async fn audit_events(browser: &mut Browser) -> Vec<AuditEvent> {
    let page: AuditPage = browser.get(&format!("{}/v1/audit", browser.base)).await.json().await.unwrap();
    page.records.iter().map(|record| serde_json::from_str::<AuditEntry>(&record.entry).unwrap().event).collect()
}

#[test]
fn scheduled_runs_are_off_unless_the_setting_says_on() {
    assert_eq!(settings_with(&[]).unwrap().scheduled_runs, ScheduledRuns::Off);
    assert_eq!(settings_with(&[("TIKK_API_ACCUMULATE", "off")]).unwrap().scheduled_runs, ScheduledRuns::Off);
    assert_eq!(settings_with(&[("TIKK_API_ACCUMULATE", "on")]).unwrap().scheduled_runs, ScheduledRuns::On);
    let refused = settings_with(&[("TIKK_API_ACCUMULATE", "1")]).err().expect("on이나 off만 받는다");
    assert!(refused.to_string().contains("TIKK_API_ACCUMULATE"));
}

#[tokio::test]
async fn turning_scheduled_runs_off_ends_the_remaining_leases_and_audits_it_once() {
    let gateway = Arc::new(Gateway::default());
    let harness = Harness::start_with(common::Options { gateway: Some(gateway.clone()), ..common::Options::default() }).await;
    let device = Device::new();
    let mut browser = leased_with_a_gateway_actor(&harness, &device).await;
    assert_eq!(lease_status(&mut browser).await, 200);

    let revoked = revoke_remaining_leases(&harness.store, Some(&*gateway), &*harness.clock).await.unwrap();
    assert_eq!(revoked, 1);
    assert_eq!(lease_status(&mut browser).await, 404);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 1, "게이트웨이 Actor도 회수한다");
    assert!(audit_events(&mut browser).await.iter().any(|event| matches!(event, AuditEvent::AccumulateLease { expires_at_ms: None })));

    assert_eq!(revoke_remaining_leases(&harness.store, Some(&*gateway), &*harness.clock).await.unwrap(), 0, "이미 끝난 임대는 다시 세지 않는다");
    assert_eq!(gateway.revoked.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_gateway_that_cannot_revoke_does_not_keep_the_sealed_lease_alive() {
    let gateway = Arc::new(Gateway::default());
    gateway.failing_revokes.store(1, Ordering::SeqCst);
    let harness = Harness::start_with(common::Options { gateway: Some(gateway.clone()), ..common::Options::default() }).await;
    let device = Device::new();
    let mut browser = leased_with_a_gateway_actor(&harness, &device).await;

    assert_eq!(revoke_remaining_leases(&harness.store, Some(&*gateway), &*harness.clock).await.unwrap(), 1);
    assert_eq!(lease_status(&mut browser).await, 404);
}

#[tokio::test]
async fn leases_without_or_with_deleted_rules_are_still_revoked() {
    let gateway = Arc::new(Gateway::default());
    let harness = Harness::start_with(common::Options { gateway: Some(gateway.clone()), ..common::Options::default() }).await;
    let now = harness.now_ms();
    let expires_secs = now / 1000 + 30 * 86_400;

    let device_a = Device::new();
    let mut no_rule_browser = harness.login("google", "lease-no-rule").await;
    assert_eq!(no_rule_browser.post("/v1/device-key", &device_a.binding(now)).await.status(), 200);
    assert_eq!(no_rule_browser.post("/v1/tickets", &device_a.ticket_request(Audience::Gw, now)).await.status(), 200);
    assert_eq!(
        no_rule_browser
            .send(Method::PUT, "/v1/accumulate/lease", &json!({"envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000}).to_string())
            .await
            .status(),
        200
    );

    let device_b = Device::new();
    let mut deleted_rule_browser = leased_with_a_gateway_actor(&harness, &device_b).await;
    assert_eq!(
        deleted_rule_browser
            .send(Method::DELETE, "/v1/documents/accumulate_rules/rule-0001", &json!({"readVersion": 1}).to_string())
            .await
            .status(),
        200
    );

    assert_eq!(lease_status(&mut no_rule_browser).await, 200);
    assert_eq!(lease_status(&mut deleted_rule_browser).await, 200);

    let revoked = revoke_remaining_leases(&harness.store, Some(&*gateway), &*harness.clock).await.unwrap();
    assert_eq!(revoked, 2);
    assert_eq!(lease_status(&mut no_rule_browser).await, 404);
    assert_eq!(lease_status(&mut deleted_rule_browser).await, 404);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 2);
    assert!(audit_events(&mut no_rule_browser).await.iter().any(|event| matches!(event, AuditEvent::AccumulateLease { expires_at_ms: None })));
    assert!(audit_events(&mut deleted_rule_browser).await.iter().any(|event| matches!(event, AuditEvent::AccumulateLease { expires_at_ms: None })));
    assert_eq!(revoke_remaining_leases(&harness.store, Some(&*gateway), &*harness.clock).await.unwrap(), 0);
}

#[tokio::test]
async fn without_a_gateway_the_remaining_leases_still_end() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = leased_with_a_gateway_actor(&harness, &device).await;
    assert_eq!(revoke_remaining_leases(&harness.store, None, &*harness.clock).await.unwrap(), 1);
    assert_eq!(lease_status(&mut browser).await, 404);
}

#[tokio::test]
async fn an_account_with_a_legacy_cell_deletes_lease_and_account_without_gateway_503() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = leased_with_a_gateway_actor(&harness, &device).await;
    let view: contract::session::SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert!(harness.store.assigned_cell(view.account).await.unwrap().is_some());

    let leftover = [
        ("TIKK_API_SHARED_DIR", "/srv/shared"),
        ("TIKK_API_INTERNAL_TOKEN", "internal-token-internal-token-0123456789"),
        ("TIKK_API_GATEWAY_INTERNAL_URL", "http://127.0.0.1:1"),
    ];
    let switched_on = settings_with(&[&leftover[..], &[("TIKK_API_GATEWAY", "on")]].concat()).unwrap();
    let on_base = harness.second_instance_through(api::accumulate::gateway_from_settings(&switched_on).unwrap(), |config| config.gateway_tickets = switched_on.config.gateway_tickets).await;
    let mut on_browser = browser.on(on_base);
    assert_eq!(on_browser.send(Method::DELETE, "/v1/accumulate/lease", "{}").await.status(), 503);
    assert_eq!(on_browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 503);

    let unset = settings_with(&leftover).unwrap();
    let unset_base = harness.second_instance_through(api::accumulate::gateway_from_settings(&unset).unwrap(), |config| config.gateway_tickets = unset.config.gateway_tickets).await;
    let mut unset_browser = browser.on(unset_base);
    assert_eq!(unset_browser.send(Method::DELETE, "/v1/accumulate/lease", "{}").await.status(), 204);
    assert_eq!(unset_browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
}

#[tokio::test]
async fn with_scheduled_runs_on_the_scheduler_still_runs_a_leased_rule() {
    let gateway = Arc::new(Gateway::default());
    let harness = Harness::start().await;
    let device = Device::new();
    let _browser = leased_with_a_gateway_actor(&harness, &device).await;
    harness.clock.advance_ms(MONDAY_TEN_MS);
    let scheduler = AccumulateScheduler { store: harness.store.clone(), market: Arc::new(Market), gateway: gateway.clone(), clock: harness.clock.clone(), cells: harness.config.cells };
    let task = api::accumulate::spawn(Arc::new(scheduler));
    tokio::time::timeout(Duration::from_secs(5), async {
        while gateway.seen.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("켜 둔 예약 실행이 게이트웨이로 한 번 나간다");
    task.abort();
    assert_eq!(gateway.seen.lock().unwrap().len(), 1);
}
