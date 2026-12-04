mod common;

use api::store::Store;
use api::store::ai::{
    AI_RESERVATION_TTL_MS, AiAdmission, AiCharge, AiDay, AiHold, AiLimitOverride, AiLimits, AiOutcome, AiQuotaKey, AiQuotaScope, AiRefusal, AiReserveRequest, AiSpend, AiTier,
};
use contract::session::LoginProvider;
use futures_util::future::join_all;

const NOW: i64 = 1_800_000_000_000;
const HOLD: AiHold = AiHold { tokens: 100, micros: 1_000 };

fn limits() -> AiLimits {
    AiLimits { day_calls: 5, month_calls: 50, day_tokens: 1_000, month_tokens: 10_000, min_interval_ms: 0 }
}

fn key(name: &str) -> AiQuotaKey {
    AiQuotaKey::derive(LoginProvider::Google, name)
}

fn request(key: AiQuotaKey, now_ms: i64, budget_micros: i64) -> AiReserveRequest {
    AiReserveRequest { key, now_ms, hold: HOLD, defaults: limits(), budget_micros }
}

fn kst(year: i32, month: u32, day: u32, hour: i64, minute: i64, second: i64) -> i64 {
    AiDay::from_civil(year, month, day).start_ms() + ((hour * 60 + minute) * 60 + second) * 1000
}

fn spend(tokens: i64, cost_micros: i64) -> AiSpend {
    AiSpend {
        model: "claude-haiku-5-5".into(),
        charge: AiCharge::Actual { input: tokens, cache_read: 0, cache_write: 0, output: 0, cost_micros },
        outcome: AiOutcome::Compiled,
        attempt: 1,
        latency_ms: 800,
        upstream_status: Some(200),
    }
}

async fn held(store: &Store, request: AiReserveRequest) -> i64 {
    match store.ai_reserve(request).await.unwrap() {
        AiAdmission::Held { reservation, .. } => reservation,
        AiAdmission::Refused(refusal) => panic!("입장해야 한다: {refusal:?}"),
    }
}

async fn refused(store: &Store, request: AiReserveRequest) -> AiRefusal {
    match store.ai_reserve(request).await.unwrap() {
        AiAdmission::Refused(refusal) => refusal,
        AiAdmission::Held { .. } => panic!("거절해야 한다"),
    }
}

#[tokio::test]
async fn concurrent_reservations_from_many_accounts_never_overshoot_the_global_budget() {
    let store = common::fresh_store().await;
    let admitted_capacity = 7;
    let budget = HOLD.micros * admitted_capacity;
    let attempts = (0..20).map(|index| {
        let store = store.clone();
        tokio::spawn(async move { store.ai_reserve(request(key(&format!("racer-{index}")), NOW, budget)).await.unwrap() })
    });
    let outcomes: Vec<AiAdmission> = join_all(attempts).await.into_iter().map(Result::unwrap).collect();
    let held_count = outcomes.iter().filter(|outcome| matches!(outcome, AiAdmission::Held { .. })).count();
    assert_eq!(held_count as i64, admitted_capacity);
    assert!(outcomes.iter().all(|outcome| matches!(outcome, AiAdmission::Held { .. } | AiAdmission::Refused(AiRefusal::Budget))));
    let state = store.ai_budget(NOW).await.unwrap();
    assert_eq!(state.held_micros, budget);
    assert_eq!(state.cost_micros, 0);
}

#[tokio::test]
async fn refused_reservations_leave_no_hold_behind() {
    let store = common::fresh_store().await;
    let budget = HOLD.micros;
    held(&store, request(key("first"), NOW, budget)).await;
    assert_eq!(refused(&store, request(key("second"), NOW, budget)).await, AiRefusal::Budget);
    let usage = store.ai_usage(key("second"), NOW).await.unwrap();
    assert_eq!(usage.day.calls, 0);
    assert_eq!(store.ai_budget(NOW).await.unwrap().held_micros, HOLD.micros);
    store.ai_settle(1, spend(10, 10), NOW).await.unwrap();
    let again = refused(&store, request(key("first"), NOW + 1, budget)).await;
    assert!(matches!(again, AiRefusal::Budget | AiRefusal::InFlight));
}

#[tokio::test]
async fn one_account_runs_one_attempt_at_a_time_even_when_ten_requests_arrive_together() {
    let store = common::fresh_store().await;
    let attempts = (0..10).map(|_| {
        let store = store.clone();
        tokio::spawn(async move { store.ai_reserve(request(key("tabs"), NOW, 1_000_000)).await.unwrap() })
    });
    let outcomes: Vec<AiAdmission> = join_all(attempts).await.into_iter().map(Result::unwrap).collect();
    assert_eq!(outcomes.iter().filter(|outcome| matches!(outcome, AiAdmission::Held { .. })).count(), 1);
    assert_eq!(outcomes.iter().filter(|outcome| matches!(outcome, AiAdmission::Refused(AiRefusal::InFlight))).count(), 9);
}

#[tokio::test]
async fn day_limits_are_strict_for_calls_and_soft_for_tokens() {
    let store = common::fresh_store().await;
    let mut now = NOW;
    for _ in 0..5 {
        let id = held(&store, request(key("daily"), now, 1_000_000)).await;
        assert!(store.ai_settle(id, spend(10, 5), now).await.unwrap());
        now += 1_000;
    }
    assert_eq!(refused(&store, request(key("daily"), now, 1_000_000)).await, AiRefusal::Quota(AiQuotaScope::DayCalls));
    let usage = store.ai_usage(key("daily"), now).await.unwrap();
    assert_eq!((usage.day.calls, usage.day.tokens, usage.day.cost_micros), (5, 50, 25));

    let heavy = key("heavy");
    let id = held(&store, request(heavy, now, 1_000_000)).await;
    store.ai_settle(id, spend(1_000, 5), now).await.unwrap();
    assert_eq!(refused(&store, request(heavy, now + 1_000, 1_000_000)).await, AiRefusal::Quota(AiQuotaScope::DayTokens));

    let nearly = key("nearly");
    let id = held(&store, request(nearly, now, 1_000_000)).await;
    store.ai_settle(id, spend(999, 5), now).await.unwrap();
    let id = held(&store, request(nearly, now + 1_000, 1_000_000)).await;
    store.ai_settle(id, spend(900, 5), now + 1_000).await.unwrap();
    assert_eq!(store.ai_usage(nearly, now + 2_000).await.unwrap().day.tokens, 1_899);
}

#[tokio::test]
async fn the_minimum_interval_is_enforced_between_reservations() {
    let store = common::fresh_store().await;
    let spaced = |at: i64| AiReserveRequest { defaults: AiLimits { min_interval_ms: 5_000, ..limits() }, ..request(key("spaced"), at, 1_000_000) };
    let id = held(&store, spaced(NOW)).await;
    store.ai_settle(id, spend(1, 1), NOW).await.unwrap();
    assert_eq!(refused(&store, spaced(NOW + 4_999)).await, AiRefusal::TooSoon { retry_at_ms: NOW + 5_000 });
    held(&store, spaced(NOW + 5_000)).await;
}

#[tokio::test]
async fn month_limits_sum_the_days_and_reset_at_the_kst_month_boundary() {
    let store = common::fresh_store().await;
    let monthly = |at: i64| AiReserveRequest { defaults: AiLimits { month_calls: 3, ..limits() }, ..request(key("monthly"), at, 1_000_000) };
    for day in 27..=29 {
        let at = kst(2026, 11, day, 10, 0, 0);
        let id = held(&store, monthly(at)).await;
        store.ai_settle(id, spend(10, 1), at).await.unwrap();
    }
    let last_second = kst(2026, 11, 30, 23, 59, 59);
    assert_eq!(refused(&store, monthly(last_second)).await, AiRefusal::Quota(AiQuotaScope::MonthCalls));
    assert_eq!(store.ai_usage(key("monthly"), last_second).await.unwrap().month.calls, 3);

    let first_second = kst(2026, 12, 1, 0, 0, 0);
    assert_eq!(first_second, last_second + 1_000);
    let id = held(&store, monthly(first_second)).await;
    let usage = store.ai_usage(key("monthly"), first_second).await.unwrap();
    assert_eq!((usage.day.calls, usage.month.calls), (0, 0));
    store.ai_settle(id, spend(10, 1), first_second).await.unwrap();
    assert_eq!(store.ai_usage(key("monthly"), first_second).await.unwrap().month.calls, 1);
}

#[tokio::test]
async fn month_token_limit_blocks_once_spent_reaches_it() {
    let store = common::fresh_store().await;
    let capped = |at: i64| AiReserveRequest { defaults: AiLimits { month_tokens: 100, day_tokens: 10_000, ..limits() }, ..request(key("tokens"), at, 1_000_000) };
    let id = held(&store, capped(NOW)).await;
    store.ai_settle(id, spend(100, 1), NOW).await.unwrap();
    assert_eq!(refused(&store, capped(NOW + 1_000)).await, AiRefusal::Quota(AiQuotaScope::MonthTokens));
}

#[tokio::test]
async fn an_attempt_that_crosses_midnight_counts_on_the_day_it_started() {
    let store = common::fresh_store().await;
    let before = kst(2026, 11, 20, 23, 59, 58);
    let id = held(&store, request(key("late"), before, 1_000_000)).await;
    let after = kst(2026, 11, 21, 0, 0, 3);
    store.ai_settle(id, spend(40, 9), after).await.unwrap();
    assert_eq!(store.ai_usage(key("late"), before).await.unwrap().day.calls, 1);
    assert_eq!(store.ai_usage(key("late"), after).await.unwrap().day.calls, 0);
    assert_eq!(store.ai_budget(before).await.unwrap().cost_micros, 9);
    assert_eq!(store.ai_budget(after).await.unwrap().cost_micros, 0);
}

#[tokio::test]
async fn settling_the_same_reservation_twice_counts_once() {
    let store = common::fresh_store().await;
    let id = held(&store, request(key("twice"), NOW, 1_000_000)).await;
    assert!(store.ai_settle(id, spend(30, 7), NOW).await.unwrap());
    assert!(!store.ai_settle(id, spend(30, 7), NOW).await.unwrap());
    let usage = store.ai_usage(key("twice"), NOW).await.unwrap();
    assert_eq!((usage.day.calls, usage.day.tokens, usage.day.cost_micros), (1, 30, 7));
    let budget = store.ai_budget(NOW).await.unwrap();
    assert_eq!((budget.calls, budget.cost_micros, budget.held_micros), (1, 7, 0));
}

#[tokio::test]
async fn concurrent_double_settlement_still_counts_once() {
    let store = common::fresh_store().await;
    let id = held(&store, request(key("race"), NOW, 1_000_000)).await;
    let settles = (0..6).map(|_| {
        let store = store.clone();
        tokio::spawn(async move { store.ai_settle(id, spend(30, 7), NOW).await.unwrap() })
    });
    let applied = join_all(settles).await.into_iter().map(Result::unwrap).filter(|applied| *applied).count();
    assert_eq!(applied, 1);
    assert_eq!(store.ai_usage(key("race"), NOW).await.unwrap().day.calls, 1);
}

#[tokio::test]
async fn expired_reservations_are_settled_at_the_held_amount_and_unblock_the_account() {
    let store = common::fresh_store().await;
    held(&store, request(key("crashed"), NOW, 1_000_000)).await;
    assert_eq!(refused(&store, request(key("crashed"), NOW + 1_000, 1_000_000)).await, AiRefusal::InFlight);
    assert_eq!(store.ai_expire(NOW + AI_RESERVATION_TTL_MS).await.unwrap(), 0);
    assert_eq!(store.ai_expire(NOW + AI_RESERVATION_TTL_MS + 1).await.unwrap(), 1);
    let usage = store.ai_usage(key("crashed"), NOW).await.unwrap();
    assert_eq!((usage.day.calls, usage.day.tokens, usage.day.cost_micros), (1, HOLD.tokens, HOLD.micros));
    let budget = store.ai_budget(NOW).await.unwrap();
    assert_eq!((budget.held_micros, budget.cost_micros), (0, HOLD.micros));
    held(&store, request(key("crashed"), NOW + AI_RESERVATION_TTL_MS + 2, 1_000_000)).await;
    assert_eq!(store.ai_expire(NOW + AI_RESERVATION_TTL_MS + 3).await.unwrap(), 0);
    let summary = store.ai_ops_summary(1, NOW).await.unwrap();
    assert_eq!(summary.top[0].outcomes.get("expired"), Some(&1));
}

#[tokio::test]
async fn retention_drops_old_rows_but_keeps_last_month_for_the_quota_key() {
    let store = common::fresh_store().await;
    let october = kst(2026, 10, 15, 12, 0, 0);
    let november = kst(2026, 11, 15, 12, 0, 0);
    for at in [october, november] {
        let id = held(&store, request(key("keeper"), at, 1_000_000)).await;
        store.ai_settle(id, spend(10, 1), at).await.unwrap();
    }
    let december = kst(2026, 12, 2, 12, 0, 0);
    store.ai_expire(december).await.unwrap();
    assert_eq!(store.ai_usage(key("keeper"), november).await.unwrap().day.calls, 1);
    assert_eq!(store.ai_usage(key("keeper"), october).await.unwrap().day.calls, 0);
}

#[tokio::test]
async fn blocked_accounts_are_refused_and_overrides_replace_the_defaults() {
    let store = common::fresh_store().await;
    store.ai_set_limits(key("banned"), AiLimitOverride::tier(AiTier::Blocked), NOW).await.unwrap();
    assert_eq!(refused(&store, request(key("banned"), NOW, 1_000_000)).await, AiRefusal::Blocked);
    assert_eq!(store.ai_budget(NOW).await.unwrap().held_micros, 0);

    let generous = AiLimitOverride { tier: AiTier::Plus, day_calls: Some(7), month_calls: None, day_tokens: None, month_tokens: None };
    store.ai_set_limits(key("plus"), generous, NOW).await.unwrap();
    let mut now = NOW;
    for _ in 0..7 {
        let id = held(&store, request(key("plus"), now, 1_000_000)).await;
        store.ai_settle(id, spend(1, 1), now).await.unwrap();
        now += 1_000;
    }
    assert_eq!(refused(&store, request(key("plus"), now, 1_000_000)).await, AiRefusal::Quota(AiQuotaScope::DayCalls));

    store.ai_set_limits(key("plus"), AiLimitOverride::tier(AiTier::Free), NOW).await.unwrap();
    assert_eq!(refused(&store, request(key("plus"), now, 1_000_000)).await, AiRefusal::Quota(AiQuotaScope::DayCalls));
}

#[tokio::test]
async fn zero_limits_refuse_without_touching_the_ledger() {
    let store = common::fresh_store().await;
    let none = AiReserveRequest { defaults: AiLimits { day_calls: 0, ..limits() }, ..request(key("zero"), NOW, 1_000_000) };
    assert_eq!(refused(&store, none).await, AiRefusal::Quota(AiQuotaScope::DayCalls));
    let too_big = AiReserveRequest { hold: AiHold { tokens: 1, micros: 2_000_000 }, ..request(key("huge"), NOW, 1_000_000) };
    assert_eq!(refused(&store, too_big).await, AiRefusal::Budget);
    assert_eq!(store.ai_budget(NOW).await.unwrap().held_micros, 0);
}

#[tokio::test]
async fn the_budget_alert_is_claimed_exactly_once_per_day() {
    let store = common::fresh_store().await;
    let id = held(&store, request(key("big"), NOW, 1_000)).await;
    assert!(store.ai_claim_budget_alert(NOW, 80, 1_000).await.unwrap());
    assert!(!store.ai_claim_budget_alert(NOW, 80, 1_000).await.unwrap());
    store.ai_settle(id, spend(1, 1), NOW).await.unwrap();
    let low = kst(2026, 12, 9, 10, 0, 0);
    let small = AiReserveRequest { hold: AiHold { tokens: 1, micros: 100 }, ..request(key("small"), low, 1_000) };
    held(&store, small).await;
    assert!(!store.ai_claim_budget_alert(low, 80, 1_000).await.unwrap());
}

#[tokio::test]
async fn the_quota_key_follows_the_identity_across_account_deletion_and_rejoining() {
    let store = common::fresh_store().await;
    let slot = store.account_for_identity(LoginProvider::Google, "rejoiner", 1, 100).await.unwrap();
    let api::store::AccountSlot::Created(first) = slot else { panic!("새 계정이어야 한다") };
    let first_key = store.ai_quota_key_of(first).await.unwrap().unwrap();
    assert_eq!(first_key, AiQuotaKey::derive(LoginProvider::Google, "rejoiner"));
    let id = held(&store, request(first_key, NOW, 1_000_000)).await;
    store.ai_settle(id, spend(25, 3), NOW).await.unwrap();

    store.delete_account(first).await.unwrap();
    assert_eq!(store.ai_quota_key_of(first).await.unwrap(), None);
    let api::store::AccountSlot::Created(second) = store.account_for_identity(LoginProvider::Google, "rejoiner", 2, 100).await.unwrap() else { panic!("새 계정이어야 한다") };
    assert_ne!(first, second);
    let second_key = store.ai_quota_key_of(second).await.unwrap().unwrap();
    assert_eq!(second_key, first_key);
    let usage = store.ai_usage(second_key, NOW + 5_000).await.unwrap();
    assert_eq!((usage.day.calls, usage.month.calls, usage.month.tokens), (1, 1, 25));

    let stranger = store.account_for_identity(LoginProvider::Naver, "rejoiner", 3, 100).await.unwrap();
    let api::store::AccountSlot::Created(stranger) = stranger else { panic!("새 계정이어야 한다") };
    assert_ne!(store.ai_quota_key_of(stranger).await.unwrap().unwrap(), first_key);
}

#[tokio::test]
async fn ops_summary_reports_days_top_accounts_statuses_and_latency_without_content() {
    let store = common::fresh_store().await;
    let mut now = NOW;
    for (name, cost, status, outcome) in [("heavy", 900, 200, AiOutcome::Compiled), ("heavy", 600, 500, AiOutcome::UpstreamError), ("light", 100, 200, AiOutcome::CompileFailed)] {
        let id = held(&store, request(key(name), now, 1_000_000)).await;
        let attempt = AiSpend { outcome, upstream_status: Some(status), ..spend(10, cost) };
        store.ai_settle(id, attempt, now).await.unwrap();
        now += 1_000;
    }
    let summary = store.ai_ops_summary(7, now).await.unwrap();
    assert_eq!(summary.days.len(), 1);
    assert_eq!((summary.days[0].calls, summary.days[0].cost_micros, summary.days[0].input_tokens), (3, 1_600, 30));
    assert_eq!(summary.top.len(), 2);
    assert_eq!(summary.top[0].quota_key, key("heavy").short());
    assert_eq!((summary.top[0].calls, summary.top[0].cost_micros), (2, 1_500));
    assert_eq!(summary.top[0].outcomes.get("compiled"), Some(&1));
    assert_eq!(summary.top[0].outcomes.get("upstream_error"), Some(&1));
    assert_eq!(summary.upstream_statuses.get(&200), Some(&2));
    assert_eq!(summary.upstream_statuses.get(&500), Some(&1));
    assert_eq!((summary.latency_p50_ms, summary.latency_p95_ms), (Some(800), Some(800)));
}

#[tokio::test]
async fn the_identity_hash_matches_what_the_migration_backfills() {
    let Ok(admin) = std::env::var("TIKK_API_TEST_DATABASE_URL") else { return };
    let pool = sqlx::PgPool::connect(&admin).await.unwrap();
    let sql: Vec<u8> = sqlx::query_scalar("SELECT sha256(convert_to('tikk-ai-quota:' || $1::text || ':' || $2::text, 'UTF8'))").bind("google").bind("한글-subject").fetch_one(&pool).await.unwrap();
    assert_eq!(sql.as_slice(), AiQuotaKey::derive(LoginProvider::Google, "한글-subject").as_bytes().as_slice());
}
