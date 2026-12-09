mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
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
    failing_runs: AtomicUsize,
    failing_revokes: AtomicUsize,
}

fn take(counter: &AtomicUsize) -> bool {
    counter.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |left| left.checked_sub(1)).is_ok()
}

impl AccumulateGateway for Gateway {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>> {
        self.seen.lock().unwrap().push(request);
        let failed = take(&self.failing_runs);
        Box::pin(async move { if failed { Err("게이트웨이 끊김".to_owned()) } else { Ok(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }) } })
    }

    fn revoke(&self, account: contract::ticket::AccountId, _: contract::ticket::CellId) -> BoxFuture<'_, Result<(), String>> {
        self.revoked.lock().unwrap().push(account);
        let failed = take(&self.failing_revokes);
        Box::pin(async move { if failed { Err("게이트웨이 끊김".to_owned()) } else { Ok(()) } })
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
    AccumulateScheduler::new(harness.store.clone(), Arc::new(Market { price }), gateway, harness.clock.clone(), harness.config.cells)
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
    assert!(gateway.revoked.lock().unwrap().is_empty(), "셀이 정해지지 않은 계정에는 Actor가 없다");
    assert_eq!(browser.post("/v1/tickets", &device.ticket_request(contract::ticket::Audience::Gw, harness.now_ms())).await.status(), 200);

    assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &body(lease_envelope(expires_secs), expires_secs * 1000)).await.status(), 200);
    assert!(gateway.revoked.lock().unwrap().is_empty(), "첫 임대는 회수할 Actor가 없다");
    assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &body(lease_envelope(expires_secs), expires_secs * 1000)).await.status(), 200);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 1, "임대를 바꾸면 옛 임대 Actor를 회수한다");

    let later_secs = expires_secs + 3600;
    gateway.failing_revokes.store(1, Ordering::SeqCst);
    assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &body(lease_envelope(later_secs), later_secs * 1000)).await.status(), 503, "옛 Actor를 회수하지 못하면 새 임대를 저장하지 않는다");
    assert_eq!(lease_expiry(&mut browser).await, Some(expires_secs * 1000));
    assert_eq!(gateway.revoked.lock().unwrap().len(), 2);

    gateway.failing_revokes.store(1, Ordering::SeqCst);
    assert_eq!(browser.send(Method::DELETE, "/v1/accumulate/lease", "{}").await.status(), 503, "회수하지 못하면 끝났다고 답하지 않는다");
    assert_eq!(lease_expiry(&mut browser).await, Some(expires_secs * 1000), "회수하지 못하면 임대를 지우지 않아 다시 끌 수 있다");
    assert_eq!(browser.send(Method::DELETE, "/v1/accumulate/lease", "{}").await.status(), 204, "다시 끄면 회수를 다시 시도한다");
    assert_eq!(lease_expiry(&mut browser).await, None);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 4);

    gateway.failing_revokes.store(1, Ordering::SeqCst);
    assert_eq!(browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 503, "회수하지 못하면 계정을 지우지 않는다");
    assert_eq!(browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(gateway.revoked.lock().unwrap().len(), 6);
}

#[tokio::test]
async fn an_expired_lease_reads_as_absent() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = signed_in(&harness, &device).await;
    let expires_secs = harness.now_ms() / 1000 + 86_400;
    let granted = browser.send(Method::PUT, "/v1/accumulate/lease", &json!({"envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000}).to_string()).await;
    assert_eq!(granted.status(), 200);
    assert_eq!(browser.get(&format!("{}/v1/accumulate/lease", browser.base)).await.status(), 200);
    harness.clock.advance_ms(86_400_000);
    assert_eq!(browser.get(&format!("{}/v1/accumulate/lease", browser.base)).await.status(), 404);
}

async fn lease_expiry(browser: &mut Browser) -> Option<i64> {
    let url = format!("{}/v1/accumulate/lease", browser.base);
    browser.get(&url).await.json::<AccumulateLeaseView>().await.map(|view| view.expires_at_ms).ok()
}

async fn sign_rule(browser: &mut Browser, device: &Device, rule: &AccumulateRule, signed_at_ms: i64, read_version: u64) {
    let signed = SignedAccumulateRule { device_key: device.public_key().fingerprint(), signed_at_ms, signature: device.sign(&rule.signing_input(signed_at_ms)), rule: rule.clone() };
    let written = browser.send(Method::PUT, &format!("/v1/documents/accumulate_rules/{}", rule.id.as_str()), &json!({"readVersion": read_version, "body": signed}).to_string()).await;
    assert_eq!(written.status(), 200);
}

async fn leased(harness: &Harness, device: &Device) -> Browser {
    let mut browser = signed_in(harness, device).await;
    let expires_secs = harness.now_ms() / 1000 + 30 * 86_400;
    assert_eq!(browser.send(Method::PUT, "/v1/accumulate/lease", &json!({"envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000}).to_string()).await.status(), 200);
    browser
}

#[tokio::test]
async fn a_rule_signed_after_todays_run_minute_waits_for_the_next_run_day() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = leased(&harness, &device).await;
    let gateway = Arc::new(Gateway::default());
    harness.clock.advance_ms(MONDAY_TEN_MS + 4 * 3600 * 1000);
    let late = rule(harness.now_ms());
    sign_rule(&mut browser, &device, &late, harness.now_ms(), 1).await;
    assert!(scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap().is_empty(), "14:00에 만든 09:30 규칙은 오늘 돌지 않는다");
    harness.clock.advance_ms(3 * 3600 * 1000);
    assert!(scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap().is_empty(), "15:15 뒤에도 놓침으로 남기지 않는다");
    assert!(gateway.seen.lock().unwrap().is_empty());
    harness.clock.advance_ms(17 * 3600 * 1000);
    let recorded = scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.iter().map(|(_, run)| run.reply.clone()).collect::<Vec<_>>(), vec![AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }]);
}

#[tokio::test]
async fn a_failed_gateway_call_is_retried_with_the_same_plan_even_after_the_cutoff() {
    let harness = Harness::start().await;
    let device = Device::new();
    let _browser = leased(&harness, &device).await;
    let gateway = Arc::new(Gateway::default());
    gateway.failing_runs.store(1, Ordering::SeqCst);
    harness.clock.advance_ms(MONDAY_TEN_MS);
    assert!(scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap().is_empty());
    harness.clock.advance_ms(6 * 3600 * 1000);
    let recorded = scheduler(&harness, Some(60_000), gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.iter().map(|(_, run)| run.reply.clone()).collect::<Vec<_>>(), vec![AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }], "선점한 실행은 놓침이 아니다");
    let seen = gateway.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].plan, seen[1].plan, "다시 보낼 때 같은 계획으로 보낸다");
}

#[tokio::test]
async fn plans_respect_the_price_cap_and_send_best_limit_as_its_own_order_type() {
    let base = rule(0);
    assert_eq!(api::accumulate::plan_for(&base, 90_000), None, "상한가를 넘으면 계획하지 않는다");
    let best = AccumulateRule { order_kind: AccumulateOrderKind::BestLimit, ..base.clone() };
    let plan = api::accumulate::plan_for(&best, 71_000).unwrap();
    assert_eq!(plan.price, OrderPrice::BestLimit);
    assert!(best.order_for(&plan).is_ok());
    let market = AccumulateRule { order_kind: AccumulateOrderKind::Market, price_cap_won: Some(70_000), ..base };
    assert_eq!(api::accumulate::plan_for(&market, 71_000), None);
}

#[derive(Default)]
struct SlowGateway {
    in_flight: Mutex<Vec<contract::ticket::AccountId>>,
    overlapped: AtomicUsize,
    runs: AtomicUsize,
}

impl AccumulateGateway for SlowGateway {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>> {
        Box::pin(async move {
            {
                let mut in_flight = self.in_flight.lock().unwrap();
                if in_flight.contains(&request.account) {
                    self.overlapped.fetch_add(1, Ordering::SeqCst);
                }
                in_flight.push(request.account);
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            self.in_flight.lock().unwrap().retain(|account| *account != request.account);
            self.runs.fetch_add(1, Ordering::SeqCst);
            Ok(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000778").unwrap(), duplicate: false })
        })
    }

    fn revoke(&self, _: contract::ticket::AccountId, _: contract::ticket::CellId) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn one_accounts_rules_due_in_the_same_minute_run_one_after_another() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = leased(&harness, &device).await;
    for id in ["rule-0002", "rule-0003"] {
        let extra = AccumulateRule { id: AccumulateRuleId::parse(id).unwrap(), ..rule(harness.now_ms()) };
        sign_rule(&mut browser, &device, &extra, harness.now_ms(), 0).await;
    }
    let gateway = Arc::new(SlowGateway::default());
    harness.clock.advance_ms(MONDAY_TEN_MS);
    let runner = AccumulateScheduler::new(harness.store.clone(), Arc::new(Market { price: Some(71_000) }), gateway.clone(), harness.clock.clone(), harness.config.cells);
    assert_eq!(runner.run_due().await.unwrap().len(), 3);
    assert_eq!(gateway.runs.load(Ordering::SeqCst), 3);
    assert_eq!(gateway.overlapped.load(Ordering::SeqCst), 0, "같은 계정의 실행이 겹치면 게이트웨이 셀이 Busy로 거절한다");
}

#[tokio::test]
async fn a_rule_edited_after_its_plan_was_claimed_gets_a_fresh_plan_instead_of_a_false_out_of_range() {
    let harness = Harness::start().await;
    let device = Device::new();
    let mut browser = leased(&harness, &device).await;
    let gateway = Arc::new(Gateway::default());
    gateway.failing_runs.store(1, Ordering::SeqCst);
    harness.clock.advance_ms(MONDAY_TEN_MS);
    assert!(scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap().is_empty());
    let smaller = AccumulateRule { basis: AccumulateBasis::Amount { won: 100_000 }, at_minute: 11 * 60, ..rule(harness.now_ms()) };
    sign_rule(&mut browser, &device, &smaller, harness.now_ms(), 1).await;
    harness.clock.advance_ms(3600 * 1000);
    let recorded = scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.iter().map(|(_, run)| run.reply.clone()).collect::<Vec<_>>(), vec![AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000777").unwrap(), duplicate: false }]);
    let seen = gateway.seen.lock().unwrap().clone();
    assert_eq!(seen.iter().map(|request| request.plan.quantity).collect::<Vec<_>>(), vec![2, 1]);
    assert!(seen[1].rule.rule.order_for(&seen[1].plan).is_ok());
}

#[tokio::test]
async fn a_closing_account_is_skipped_by_the_scheduler_without_failing_other_accounts() {
    let harness = Harness::start().await;
    let Some(path) = harness.database.sqlite_path() else { return };
    let alice_device = Device::new();
    let mut alice = leased(&harness, &alice_device).await;
    let session: serde_json::Value = alice.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let alice_id = contract::ticket::AccountId::from_base64url(session["account"].as_str().unwrap()).unwrap();

    let bob_device = Device::new();
    let mut bob = harness.login("naver", "bob").await;
    assert_eq!(bob.post("/v1/device-key", &bob_device.binding(harness.now_ms())).await.status(), 200);
    let expires_secs = harness.now_ms() / 1000 + 30 * 86_400;
    let body = contract::accumulate::AccumulateLeaseGrant { envelope: lease_envelope(expires_secs), expires_at_ms: expires_secs * 1000 };
    assert_eq!(bob.send(reqwest::Method::PUT, "/v1/accumulate/lease", &serde_json::to_string(&body).unwrap()).await.status(), 200);
    sign_rule(&mut bob, &bob_device, &rule(harness.now_ms()), harness.now_ms(), 0).await;

    let pool = sqlx::sqlite::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(&path).foreign_keys(true)).await.unwrap();
    sqlx::query("INSERT INTO account_closures (account_id) VALUES ($1)").bind(alice_id.as_bytes().as_slice()).execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM accumulate_leases WHERE account_id = $1").bind(alice_id.as_bytes().as_slice()).execute(&pool).await.unwrap();
    pool.close().await;

    let gateway = Arc::new(Gateway::default());
    harness.clock.advance_ms(MONDAY_TEN_MS);
    let recorded = scheduler(&harness, Some(71_000), gateway.clone()).run_due().await.unwrap();
    assert_eq!(recorded.len(), 1);
    assert_ne!(recorded[0].0, alice_id);
}

const SCHEDULER_TICK_MS: i64 = 20_000;

async fn three_leased_daily_rules(harness: &Harness) {
    let device = Device::new();
    let mut browser = leased(harness, &device).await;
    for id in ["rule-0002", "rule-0003"] {
        let extra = AccumulateRule { id: AccumulateRuleId::parse(id).unwrap(), ..rule(harness.now_ms()) };
        sign_rule(&mut browser, &device, &extra, harness.now_ms(), 0).await;
    }
}

#[tokio::test]
async fn a_rule_known_to_be_recorded_today_is_not_asked_about_again_on_later_ticks() {
    let harness = Harness::start().await;
    three_leased_daily_rules(&harness).await;
    let gateway = Arc::new(Gateway::default());
    let runner = scheduler(&harness, Some(71_000), gateway.clone());
    harness.clock.advance_ms(MONDAY_TEN_MS);
    assert_eq!(runner.run_due().await.unwrap().len(), 3);
    let lookups_after_first_tick = runner.recorded_lookups();
    for _ in 0..180 {
        harness.clock.advance_ms(SCHEDULER_TICK_MS);
        assert!(runner.run_due().await.unwrap().is_empty());
    }
    assert_eq!(runner.recorded_lookups(), lookups_after_first_tick, "기록됨이 확인된 규칙은 그날 다시 조회하지 않는다");
    assert_eq!(gateway.seen.lock().unwrap().len(), 3, "같은 날 같은 규칙은 한 번만 게이트웨이로 간다");
}

#[tokio::test]
async fn the_recorded_set_is_dropped_when_the_date_changes_so_rules_run_again_the_next_day() {
    let harness = Harness::start().await;
    three_leased_daily_rules(&harness).await;
    let gateway = Arc::new(Gateway::default());
    let runner = scheduler(&harness, Some(71_000), gateway.clone());
    harness.clock.advance_ms(MONDAY_TEN_MS);
    assert_eq!(runner.run_due().await.unwrap().len(), 3);
    assert!(runner.run_due().await.unwrap().is_empty());
    harness.clock.advance_ms(24 * 3600 * 1000);
    let next_day = runner.run_due().await.unwrap();
    assert_eq!(next_day.len(), 3);
    assert!(next_day.iter().all(|(_, run)| run.run_date == "20270119"));
    assert!(runner.run_due().await.unwrap().is_empty());
    let seen = gateway.seen.lock().unwrap().clone();
    assert_eq!(seen.iter().filter(|request| request.run_date == "20270118").count(), 3);
    assert_eq!(seen.iter().filter(|request| request.run_date == "20270119").count(), 3);
}
