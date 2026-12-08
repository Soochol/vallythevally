mod common;

use std::sync::{Arc, Mutex};

use api::accumulate::{AccumulateGateway, AccumulateMarket, AccumulateScheduler, AppAccumulateClaimReply, AppAccumulateClaimRequest, AppAccumulateReleaseClaimRequest, AppAccumulateRunRequest};
use api::settings::ScheduledRuns;
use common::{Browser, Device, Harness, Options, VAULT_ORIGIN};
use contract::accumulate::{AccumulateBasis, AccumulateCycle, AccumulateOrderKind, AccumulatePlan, AccumulateRule, AccumulateRuleId, AccumulateRunRecord, AccumulateRunReply, AccumulateRunRequest, AccumulateSkip, SignedAccumulateRule};
use contract::audit::{AuditEntry, AuditEvent, AuditPage, OrderAuditOrigin};
use contract::envelope::{EnvelopeNonce, HPKE_ENC_BYTES, RecipientKeyId, SealPurpose, SealedEnvelope};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayError, GatewayErrorCode, OrderNo, OrderPrice, OrderVenue};
use contract::session::ApiErrorBody;
use contract::{Broker, SymbolCode};
use domain::{KstDate, Weekday};
use futures_util::future::BoxFuture;
use reqwest::Method;
use serde_json::json;

fn sample_rule(id: &str, now_ms: i64) -> AccumulateRule {
    AccumulateRule {
        id: AccumulateRuleId::parse(id).unwrap(),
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

fn sample_plan() -> AccumulatePlan {
    AccumulatePlan { quantity: 2, price: OrderPrice::Limit { price: 71_000 }, reference_price_won: 71_000, venue: OrderVenue::Krx }
}

async fn signed_in_with_rule(harness: &Harness, subject: &str, rule_id: &str) -> (Browser, Device) {
    let device = Device::new();
    let mut browser = harness.login("google", subject).await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    let now = harness.now_ms();
    let rule = sample_rule(rule_id, now);
    let signed = SignedAccumulateRule { device_key: device.public_key().fingerprint(), signed_at_ms: now, signature: device.sign(&rule.signing_input(now)), rule };
    let written = browser.send(Method::PUT, &format!("/v1/documents/accumulate_rules/{rule_id}"), &json!({ "readVersion": 0, "body": signed }).to_string()).await;
    assert_eq!(written.status(), 200);
    (browser, device)
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

#[tokio::test]
async fn app_claim_is_idempotent_for_the_same_device_and_refused_for_another_device() {
    let harness = Harness::start_with(Options { accumulate: ScheduledRuns::Off, ..Options::default() }).await;
    let (mut browser, _) = signed_in_with_rule(&harness, "alice", "rule-0001").await;
    let body = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0001").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();

    let first = browser.send_from(Method::POST, "/v1/accumulate/claims", &body, VAULT_ORIGIN).await;
    assert_eq!(first.status(), 200);
    assert_eq!(first.headers()["access-control-allow-origin"], VAULT_ORIGIN);
    assert_eq!(first.headers()["access-control-allow-credentials"], "true");
    let reply: AppAccumulateClaimReply = first.json().await.unwrap();
    assert_eq!(reply.rule_id.as_str(), "rule-0001");
    assert_eq!(reply.run_date, "20270118");
    assert_eq!(reply.plan, sample_plan());
    assert_eq!(reply.idempotency_key.as_str(), "acc-rule-0001-20270118");

    let replanned = AccumulatePlan { quantity: 1, ..sample_plan() };
    let retried_body = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0001").unwrap(),
        run_date: "20270118".to_owned(),
        plan: replanned,
    })
    .unwrap();
    let retried = browser.send_from(Method::POST, "/v1/accumulate/claims", &retried_body, VAULT_ORIGIN).await;
    assert_eq!(retried.status(), 200);
    let retried: AppAccumulateClaimReply = retried.json().await.unwrap();
    assert_eq!(retried.plan, replanned);
    assert_eq!(retried.idempotency_key.as_str(), "acc-rule-0001-20270118");

    let mut other = harness.login("google", "alice").await;
    assert_eq!(other.post("/v1/device-key", &Device::new().binding(harness.now_ms())).await.status(), 200);
    let refused = other.send_from(Method::POST, "/v1/accumulate/claims", &body, VAULT_ORIGIN).await;
    assert_eq!(error_code(refused).await, (409, "already_claimed".to_owned()));
    let mut unbound = harness.login("google", "alice").await;
    let refused = unbound.send_from(Method::POST, "/v1/accumulate/claims", &body, VAULT_ORIGIN).await;
    assert_eq!(error_code(refused).await, (409, "already_claimed".to_owned()));

    let next_day_body = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0001").unwrap(),
        run_date: "20270119".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    let mut seat_a = browser.on(harness.base.clone());
    let (res_a, res_b) = tokio::join!(
        seat_a.send_from(Method::POST, "/v1/accumulate/claims", &next_day_body, VAULT_ORIGIN),
        other.send_from(Method::POST, "/v1/accumulate/claims", &next_day_body, VAULT_ORIGIN),
    );
    let mut statuses = [res_a.status().as_u16(), res_b.status().as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
}

#[tokio::test]
async fn app_claim_validates_origin_rule_plan_and_date() {
    let harness = Harness::start().await;
    let (mut browser, _) = signed_in_with_rule(&harness, "bob", "rule-0002").await;

    for origin in [OrderAuditOrigin::Web, OrderAuditOrigin::Gateway] {
        let body = serde_json::to_string(&AppAccumulateClaimRequest {
            origin,
            rule_id: AccumulateRuleId::parse("rule-0002").unwrap(),
            run_date: "20270118".to_owned(),
            plan: sample_plan(),
        })
        .unwrap();
        assert_eq!(error_code(browser.post("/v1/accumulate/claims", &body).await).await, (400, "invalid_request".to_owned()));
    }

    let bad_date = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0002").unwrap(),
        run_date: "20270230".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &bad_date).await).await, (400, "invalid_request".to_owned()));

    let non_krx = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0002").unwrap(),
        run_date: "20270118".to_owned(),
        plan: AccumulatePlan { venue: OrderVenue::Sor, ..sample_plan() },
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &non_krx).await).await, (400, "invalid_request".to_owned()));

    let over_cap = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0002").unwrap(),
        run_date: "20270118".to_owned(),
        plan: AccumulatePlan { quantity: 1, price: OrderPrice::Limit { price: 85_000 }, reference_price_won: 85_000, venue: OrderVenue::Krx },
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &over_cap).await).await, (400, "invalid_request".to_owned()));

    let missing_rule = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-9999").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &missing_rule).await).await, (404, "document_not_found".to_owned()));

    let valid = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0002").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(browser.send_from(Method::POST, "/v1/accumulate/claims", &valid, "https://evil.example").await.status(), 403);

    harness.clock.advance_ms(20 * 86_400_000);
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    harness.clock.advance_ms(11 * 86_400_000);
    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &valid).await).await, (400, "invalid_request".to_owned()));
}

#[tokio::test]
async fn app_run_records_audit_is_idempotent_on_retry_and_blocks_later_claims() {
    let harness = Harness::start_with(Options { accumulate: ScheduledRuns::Off, ..Options::default() }).await;
    let (mut browser, _) = signed_in_with_rule(&harness, "carol", "rule-0003").await;

    let claim_day1 = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0003").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(browser.send_from(Method::POST, "/v1/accumulate/claims", &claim_day1, VAULT_ORIGIN).await.status(), 200);

    let accepted = AppAccumulateRunRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0003").unwrap(),
        run_date: "20270118".to_owned(),
        reply: AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000123").unwrap(), duplicate: false },
    };
    let accepted_json = serde_json::to_string(&accepted).unwrap();

    let first = browser.send_from(Method::POST, "/v1/accumulate/runs", &accepted_json, VAULT_ORIGIN).await;
    assert_eq!(first.status(), 200);
    assert_eq!(first.headers()["access-control-allow-origin"], VAULT_ORIGIN);
    let recorded: AccumulateRunRecord = first.json().await.unwrap();
    assert_eq!(recorded.rule_id.as_str(), "rule-0003");
    assert_eq!(recorded.run_date, "20270118");
    assert_eq!(recorded.reply, accepted.reply);

    harness.clock.advance_ms(5_000);
    let retry = browser.send_from(Method::POST, "/v1/accumulate/runs", &accepted_json, VAULT_ORIGIN).await;
    assert_eq!(retry.status(), 200);
    let retried: AccumulateRunRecord = retry.json().await.unwrap();
    assert_eq!(retried, recorded);

    let conflicting = serde_json::to_string(&AppAccumulateRunRequest {
        reply: AccumulateRunReply::Skipped { reason: AccumulateSkip::Missed },
        ..accepted.clone()
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/runs", &conflicting).await).await, (409, "already_recorded".to_owned()));

    let late_claim = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0003").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &late_claim).await).await, (409, "already_recorded".to_owned()));

    let claim_day2 = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0003").unwrap(),
        run_date: "20270119".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(browser.post("/v1/accumulate/claims", &claim_day2).await.status(), 200);

    let refused = serde_json::to_string(&AppAccumulateRunRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0003").unwrap(),
        run_date: "20270119".to_owned(),
        reply: AccumulateRunReply::Refused { error: GatewayError { code: GatewayErrorCode::BusinessRejected, retry_at_ms: None, manual_action_required: false } },
    })
    .unwrap();
    assert_eq!(browser.post("/v1/accumulate/runs", &refused).await.status(), 200);

    let runs_from_vault = browser.get_from(&format!("{}/v1/accumulate/runs", harness.base), VAULT_ORIGIN).await;
    assert_eq!(runs_from_vault.status(), 200);
    assert_eq!(runs_from_vault.headers()["access-control-allow-origin"], VAULT_ORIGIN);
    let runs: Vec<AccumulateRunRecord> = runs_from_vault.json().await.unwrap();
    assert_eq!(runs.len(), 2);

    let audit: AuditPage = browser.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
    let run_events: Vec<AuditEvent> = audit
        .records
        .iter()
        .map(|record| serde_json::from_str::<AuditEntry>(&record.entry).unwrap().event)
        .filter(|event| matches!(event, AuditEvent::AccumulateRun { .. }))
        .collect();
    assert_eq!(run_events.len(), 2);
}

#[tokio::test]
async fn app_run_rejects_non_app_origin_and_preflight_allows_vault_methods() {
    let harness = Harness::start().await;
    let (mut browser, _) = signed_in_with_rule(&harness, "dave", "rule-0004").await;

    for origin in [OrderAuditOrigin::Web, OrderAuditOrigin::Gateway] {
        let body = serde_json::to_string(&AppAccumulateRunRequest {
            origin,
            rule_id: AccumulateRuleId::parse("rule-0004").unwrap(),
            run_date: "20270118".to_owned(),
            reply: AccumulateRunReply::Skipped { reason: AccumulateSkip::Missed },
        })
        .unwrap();
        assert_eq!(error_code(browser.post("/v1/accumulate/runs", &body).await).await, (400, "invalid_request".to_owned()));
    }

    let claims_preflight = browser
        .http
        .request(Method::OPTIONS, format!("{}/v1/accumulate/claims", harness.base))
        .header("origin", VAULT_ORIGIN)
        .header("access-control-request-method", "POST")
        .send()
        .await
        .unwrap();
    assert_eq!(claims_preflight.status(), 204);
    assert_eq!(claims_preflight.headers()["access-control-allow-origin"], VAULT_ORIGIN);
    assert_eq!(claims_preflight.headers()["access-control-allow-methods"], "POST");

    let claims_delete_preflight = browser
        .http
        .request(Method::OPTIONS, format!("{}/v1/accumulate/claims", harness.base))
        .header("origin", VAULT_ORIGIN)
        .header("access-control-request-method", "DELETE")
        .send()
        .await
        .unwrap();
    assert_eq!(claims_delete_preflight.status(), 204);
    assert_eq!(claims_delete_preflight.headers()["access-control-allow-methods"], "DELETE");

    let runs_get_preflight = browser
        .http
        .request(Method::OPTIONS, format!("{}/v1/accumulate/runs", harness.base))
        .header("origin", VAULT_ORIGIN)
        .header("access-control-request-method", "GET")
        .send()
        .await
        .unwrap();
    assert_eq!(runs_get_preflight.status(), 204);
    assert_eq!(runs_get_preflight.headers()["access-control-allow-methods"], "GET");

    let runs_post_preflight = browser
        .http
        .request(Method::OPTIONS, format!("{}/v1/accumulate/runs", harness.base))
        .header("origin", VAULT_ORIGIN)
        .header("access-control-request-method", "POST")
        .send()
        .await
        .unwrap();
    assert_eq!(runs_post_preflight.status(), 204);
    assert_eq!(runs_post_preflight.headers()["access-control-allow-methods"], "POST");

    assert_eq!(browser.get_from(&format!("{}/v1/accumulate/runs", harness.base), "https://evil.example").await.status(), 403);
}

struct StaticMarket {
    price: Option<u64>,
}

impl AccumulateMarket for StaticMarket {
    fn is_trading_day(&self, day: KstDate) -> bool {
        !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
    }

    fn price<'a>(&'a self, _: &'a SymbolCode) -> BoxFuture<'a, Option<u64>> {
        Box::pin(async move { self.price })
    }
}

#[derive(Default)]
struct RecordingGateway {
    seen: Mutex<Vec<AccumulateRunRequest>>,
    fail: std::sync::atomic::AtomicBool,
}

impl AccumulateGateway for RecordingGateway {
    fn run(&self, request: AccumulateRunRequest) -> BoxFuture<'_, Result<AccumulateRunReply, String>> {
        self.seen.lock().unwrap().push(request);
        let fail = self.fail.load(std::sync::atomic::Ordering::SeqCst);
        Box::pin(async move {
            if fail {
                Err("gateway down".to_owned())
            } else {
                Ok(AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000999").unwrap(), duplicate: false })
            }
        })
    }

    fn revoke(&self, _: contract::ticket::AccountId, _: contract::ticket::CellId) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
}

fn lease_envelope(expires_at_secs: i64) -> String {
    SealedEnvelope {
        purpose: SealPurpose::LeaseToGateway,
        recipient: RecipientKeyId(77),
        expires_at: expires_at_secs,
        nonce: EnvelopeNonce::from_bytes([5; 16]),
        enc: [4; HPKE_ENC_BYTES],
        ciphertext: vec![1, 2, 3],
    }
    .to_base64url()
    .unwrap()
}

#[tokio::test]
async fn server_scheduler_never_adopts_app_claim_before_or_after_cutoff() {
    let harness = Harness::start().await;
    let (mut browser, _) = signed_in_with_rule(&harness, "eve", "rule-0005").await;
    let expires_secs = harness.now_ms() / 1000 + 10 * 86_400;
    let granted = browser
        .send(Method::PUT, "/v1/accumulate/lease", &json!({ "envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000 }).to_string())
        .await;
    assert_eq!(granted.status(), 200);

    let claim_body = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0005").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(browser.post("/v1/accumulate/claims", &claim_body).await.status(), 200);

    let gateway = Arc::new(RecordingGateway::default());
    let runner = AccumulateScheduler {
        store: harness.store.clone(),
        market: Arc::new(StaticMarket { price: Some(71_000) }),
        gateway: gateway.clone(),
        clock: harness.clock.clone(),
        cells: harness.config.cells,
    };

    let monday_ten_ms: i64 = 65 * 3600 * 1000;
    harness.clock.advance_ms(monday_ten_ms);
    assert!(runner.run_due().await.unwrap().is_empty());
    assert!(gateway.seen.lock().unwrap().is_empty());

    harness.clock.advance_ms(5 * 3600 * 1000 + 20 * 60 * 1000);
    assert!(runner.run_due().await.unwrap().is_empty());
    assert!(gateway.seen.lock().unwrap().is_empty());

    let accepted = serde_json::to_string(&AppAccumulateRunRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0005").unwrap(),
        run_date: "20270118".to_owned(),
        reply: AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000124").unwrap(), duplicate: false },
    })
    .unwrap();
    assert_eq!(browser.post("/v1/accumulate/runs", &accepted).await.status(), 200);
}

#[tokio::test]
async fn app_run_requires_app_claim_and_active_rule_and_release_only_frees_unrecorded_app_claim() {
    let harness = Harness::start().await;
    let (mut browser, _) = signed_in_with_rule(&harness, "frank", "rule-0006").await;
    let expires_secs = harness.now_ms() / 1000 + 10 * 86_400;
    assert_eq!(
        browser
            .send(Method::PUT, "/v1/accumulate/lease", &json!({ "envelope": lease_envelope(expires_secs), "expiresAtMs": expires_secs * 1000 }).to_string())
            .await
            .status(),
        200
    );

    let accepted_without_claim = serde_json::to_string(&AppAccumulateRunRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0006").unwrap(),
        run_date: "20270118".to_owned(),
        reply: AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000125").unwrap(), duplicate: false },
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/runs", &accepted_without_claim).await).await, (409, "claim_required".to_owned()));

    let missing_rule = serde_json::to_string(&AppAccumulateRunRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-9998").unwrap(),
        run_date: "20270118".to_owned(),
        reply: AccumulateRunReply::Skipped { reason: AccumulateSkip::Missed },
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/runs", &missing_rule).await).await, (404, "document_not_found".to_owned()));

    let claim_body = serde_json::to_string(&AppAccumulateClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0006").unwrap(),
        run_date: "20270118".to_owned(),
        plan: sample_plan(),
    })
    .unwrap();
    assert_eq!(browser.post("/v1/accumulate/claims", &claim_body).await.status(), 200);

    let release_body = serde_json::to_string(&AppAccumulateReleaseClaimRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0006").unwrap(),
        run_date: "20270118".to_owned(),
    })
    .unwrap();
    let released = browser.send_from(Method::DELETE, "/v1/accumulate/claims", &release_body, VAULT_ORIGIN).await;
    assert_eq!(released.status(), 200);
    assert_eq!(released.json::<serde_json::Value>().await.unwrap()["released"], json!(true));

    let gateway = Arc::new(RecordingGateway::default());
    gateway.fail.store(true, std::sync::atomic::Ordering::SeqCst);
    let runner = AccumulateScheduler {
        store: harness.store.clone(),
        market: Arc::new(StaticMarket { price: Some(71_000) }),
        gateway: gateway.clone(),
        clock: harness.clock.clone(),
        cells: harness.config.cells,
    };
    harness.clock.advance_ms(65 * 3600 * 1000);
    assert!(runner.run_due().await.unwrap().is_empty());
    assert_eq!(gateway.seen.lock().unwrap().len(), 1);

    assert_eq!(error_code(browser.post("/v1/accumulate/claims", &claim_body).await).await, (409, "already_claimed".to_owned()));
    let release_server_claim = browser.send_from(Method::DELETE, "/v1/accumulate/claims", &release_body, VAULT_ORIGIN).await;
    assert_eq!(release_server_claim.status(), 200);
    assert_eq!(release_server_claim.json::<serde_json::Value>().await.unwrap()["released"], json!(false));

    let skip_over_server = serde_json::to_string(&AppAccumulateRunRequest {
        origin: OrderAuditOrigin::App,
        rule_id: AccumulateRuleId::parse("rule-0006").unwrap(),
        run_date: "20270118".to_owned(),
        reply: AccumulateRunReply::Skipped { reason: AccumulateSkip::Missed },
    })
    .unwrap();
    assert_eq!(error_code(browser.post("/v1/accumulate/runs", &skip_over_server).await).await, (409, "already_claimed".to_owned()));
}

#[tokio::test]
async fn app_claimed_run_is_recorded_even_after_the_rule_expires_or_is_deleted() {
    let harness = Harness::start_with(Options { accumulate: ScheduledRuns::Off, ..Options::default() }).await;
    let (mut browser, _) = signed_in_with_rule(&harness, "grace", "rule-0007").await;
    let claim = |run_date: &str| {
        serde_json::to_string(&AppAccumulateClaimRequest { origin: OrderAuditOrigin::App, rule_id: AccumulateRuleId::parse("rule-0007").unwrap(), run_date: run_date.to_owned(), plan: sample_plan() }).unwrap()
    };
    let record = |run_date: &str, reply: AccumulateRunReply| {
        serde_json::to_string(&AppAccumulateRunRequest { origin: OrderAuditOrigin::App, rule_id: AccumulateRuleId::parse("rule-0007").unwrap(), run_date: run_date.to_owned(), reply }).unwrap()
    };
    let accepted = || AccumulateRunReply::Accepted { order_no: OrderNo::parse("0000127").unwrap(), duplicate: false };
    assert_eq!(browser.post("/v1/accumulate/claims", &claim("20270118")).await.status(), 200);
    assert_eq!(browser.post("/v1/accumulate/claims", &claim("20270119")).await.status(), 200);

    harness.clock.advance_ms(20 * 86_400_000);
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    harness.clock.advance_ms(11 * 86_400_000);
    assert_eq!(browser.post("/v1/accumulate/runs", &record("20270118", accepted())).await.status(), 200);
    let unclaimed = record("20270120", AccumulateRunReply::Skipped { reason: AccumulateSkip::Missed });
    assert_eq!(error_code(browser.post("/v1/accumulate/runs", &unclaimed).await).await, (400, "invalid_request".to_owned()));

    let deleted = browser.send(Method::DELETE, "/v1/documents/accumulate_rules/rule-0007", &json!({ "readVersion": 1 }).to_string()).await;
    assert_eq!(deleted.status(), 200);
    assert_eq!(browser.post("/v1/accumulate/runs", &record("20270119", accepted())).await.status(), 200);
    assert_eq!(error_code(browser.post("/v1/accumulate/runs", &unclaimed).await).await, (404, "document_not_found".to_owned()));
}
