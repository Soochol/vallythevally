use crate::common;

use api::store::{FieldUpdate, IdentityEntry, ProfileUpdate, SESSION_ABSOLUTE_SECONDS, SESSION_CACHE_SECONDS, SESSION_IDLE_SECONDS, SessionCacheStats, Store, TermsVersion};
use common::Harness;
use contract::session::{LoginProvider, SessionView};
use contract::ticket::AccountId;
use domain::{KstDate, KstTime, TimeOfDay};
use reqwest::Method;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};

async fn pool_of(harness: &Harness) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(harness.database.sqlite_path().unwrap()).foreign_keys(true)).await.unwrap()
}

async fn recorded_days(pool: &SqlitePool, account: AccountId) -> Vec<i64> {
    sqlx::query_scalar("SELECT day FROM account_attendance_days WHERE account_id = $1 ORDER BY day")
        .bind(account.as_bytes().as_slice())
        .fetch_all(pool)
        .await
        .unwrap()
}

async fn total_attendance_rows(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM account_attendance_days").fetch_one(pool).await.unwrap()
}

fn advance_to_kst(harness: &Harness, date: KstDate, time: TimeOfDay) {
    let target_ms = KstTime::from_kst_civil(date, time).unix() * 1_000;
    let delta_ms = target_ms - harness.now_ms();
    assert!(delta_ms >= 0, "target {date} {time} must not precede current clock");
    harness.clock.advance_ms(delta_ms);
}

fn cache_delta(before: SessionCacheStats, after: SessionCacheStats) -> SessionCacheStats {
    SessionCacheStats { hits: after.hits - before.hits, misses: after.misses - before.misses }
}

#[tokio::test]
async fn same_kst_day_requests_across_devices_and_cache_expiry_record_once() {
    let harness = Harness::start().await;
    let mut device_a = harness.login("google", "attendance-same-day").await;
    let mut device_b = harness.login("google", "attendance-same-day").await;
    let pool = pool_of(&harness).await;

    let today = KstTime::from_unix(harness.now_ms() / 1_000).kst_date();
    let view: SessionView = device_a.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 1);
    assert_eq!(recorded_days(&pool, view.account).await, vec![today.days_since_epoch()]);

    assert_eq!(device_a.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(device_b.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    harness.clock.advance_ms((SESSION_CACHE_SECONDS + 5) * 1_000);
    assert_eq!(device_a.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(device_b.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 1);
    assert_eq!(recorded_days(&pool, view.account).await, vec![today.days_since_epoch()]);
}

#[tokio::test]
async fn kst_midnight_rollover_records_next_day_across_touch_and_cache_hit() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "attendance-midnight").await;
    let pool = pool_of(&harness).await;

    let day1 = KstTime::from_unix(harness.now_ms() / 1_000).kst_date();
    let day2 = day1.add_days(1);
    let day3 = day1.add_days(2);

    advance_to_kst(&harness, day1, TimeOfDay::hms(23, 50, 0).unwrap());
    let view: SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 1);

    advance_to_kst(&harness, day2, TimeOfDay::hms(0, 5, 0).unwrap());
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 2);
    assert_eq!(recorded_days(&pool, view.account).await, vec![day1.days_since_epoch(), day2.days_since_epoch()]);

    advance_to_kst(&harness, day2, TimeOfDay::hms(23, 59, 55).unwrap());
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    let before_cache = harness.store.session_cache_stats();
    advance_to_kst(&harness, day3, TimeOfDay::hms(0, 0, 2).unwrap());
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(cache_delta(before_cache, harness.store.session_cache_stats()), SessionCacheStats { hits: 1, misses: 0 });
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 3);
    assert_eq!(
        recorded_days(&pool, view.account).await,
        vec![day1.days_since_epoch(), day2.days_since_epoch(), day3.days_since_epoch()]
    );
}

#[tokio::test]
async fn same_day_requests_submit_zero_extra_db_writes_and_reopen_warms_once() {
    let store = common::sqlite_store().await;
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "attendance-zero-writes-store", common::START_SECS, 10, &terms).await.unwrap() else {
        panic!("expected created account");
    };
    let token_a = "attendance-zero-writes-session-token-a-0001";
    let token_b = "attendance-zero-writes-session-token-b-0002";
    store.insert_session(token_a, account, LoginProvider::Google, common::START_SECS).await.unwrap();
    store.insert_session(token_b, account, LoginProvider::Google, common::START_SECS).await.unwrap();

    let jobs_before_first = store.stats().jobs;
    assert!(store.touch_session(token_a, common::START_SECS).await.unwrap().is_some());
    assert_eq!(store.stats().jobs - jobs_before_first, 1);

    let jobs_after_first = store.stats().jobs;
    assert!(store.touch_session(token_a, common::START_SECS + 1).await.unwrap().is_some());
    assert!(store.touch_session(token_b, common::START_SECS + 2).await.unwrap().is_some());
    assert!(store.touch_session(token_a, common::START_SECS + SESSION_CACHE_SECONDS + 2).await.unwrap().is_some());
    assert!(store.touch_session(token_b, common::START_SECS + SESSION_CACHE_SECONDS + 3).await.unwrap().is_some());
    assert_eq!(store.stats().jobs, jobs_after_first);

    store.update_profile(account, ProfileUpdate { nickname: FieldUpdate::Set("별빛".to_owned()), email: FieldUpdate::Keep }).await.unwrap();
    let jobs_after_profile = store.stats().jobs;
    assert!(store.touch_session(token_b, common::START_SECS + SESSION_CACHE_SECONDS + 4).await.unwrap().is_some());
    assert_eq!(store.stats().jobs, jobs_after_profile);

    let reopened = Store::sqlite(&store.database.sqlite_path().unwrap(), common::GROUP_COMMIT).await.unwrap();
    let now = common::START_SECS + SESSION_CACHE_SECONDS + 5;
    assert_eq!(reopened.stats().jobs, 0);
    assert!(reopened.touch_session(token_a, now).await.unwrap().is_some());
    assert_eq!(reopened.stats().jobs, 1);
    assert!(reopened.touch_session(token_a, now + 1).await.unwrap().is_some());
    assert!(reopened.touch_session(token_b, now + SESSION_CACHE_SECONDS + 2).await.unwrap().is_some());
    assert_eq!(reopened.stats().jobs, 1);
    assert_eq!(reopened.attendance_days(account).await.unwrap(), 1);

    let harness = Harness::start().await;
    let pool = pool_of(&harness).await;
    let mut device_a = harness.login("google", "attendance-zero-writes-http").await;
    let view: SessionView = device_a.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 1);

    sqlx::query("CREATE TABLE attendance_write_attempts (n INTEGER NOT NULL)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("CREATE TRIGGER track_attendance_writes BEFORE INSERT ON account_attendance_days BEGIN INSERT INTO attendance_write_attempts VALUES (1); END")
        .execute(&pool)
        .await
        .unwrap();

    let mut device_b = harness.login("google", "attendance-zero-writes-http").await;
    assert_eq!(device_a.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(device_b.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    harness.clock.advance_ms((SESSION_CACHE_SECONDS + 2) * 1_000);
    assert_eq!(device_a.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(device_b.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    let attempts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attendance_write_attempts").fetch_one(&pool).await.unwrap();
    assert_eq!(attempts, 0);
}

#[tokio::test]
async fn attendance_write_failure_does_not_fail_request_or_poison_cache() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "attendance-failure").await;
    let pool = pool_of(&harness).await;

    sqlx::query("CREATE TRIGGER fail_attendance BEFORE INSERT ON account_attendance_days BEGIN SELECT RAISE(ABORT, 'forced_attendance_failure'); END")
        .execute(&pool)
        .await
        .unwrap();

    let response = browser.get(&format!("{}/v1/session", harness.base)).await;
    assert_eq!(response.status(), 200);
    let view: SessionView = response.json().await.unwrap();
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 0);

    sqlx::query("DROP TRIGGER fail_attendance").execute(&pool).await.unwrap();

    let retry = browser.get(&format!("{}/v1/session", harness.base)).await;
    assert_eq!(retry.status(), 200);
    assert_eq!(harness.store.attendance_days(view.account).await.unwrap(), 1);
}

#[tokio::test]
async fn unauthenticated_revoked_and_expired_sessions_record_no_attendance() {
    let harness = Harness::start().await;
    let pool = pool_of(&harness).await;

    let mut anon = harness.browser();
    assert_eq!(anon.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    anon.cookies.insert("tikk_session".to_owned(), "unknown-attendance-token-0000000000000000".to_owned());
    assert_eq!(anon.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    assert_eq!(total_attendance_rows(&pool).await, 0);

    let mut revoked = harness.login("google", "attendance-revoked").await;
    let revoked_cookie = revoked.cookies.get("tikk_session").unwrap().clone();
    let revoked_view: SessionView = revoked.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(harness.store.attendance_days(revoked_view.account).await.unwrap(), 1);
    assert_eq!(revoked.post("/v1/session/logout", "{}").await.status(), 204);

    let mut idle_expired = harness.login("google", "attendance-idle-expired").await;
    let mut abs_expired = harness.login("google", "attendance-abs-expired").await;
    let abs_view: SessionView = abs_expired.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(harness.store.attendance_days(abs_view.account).await.unwrap(), 1);

    let day_ms = 24 * 60 * 60 * 1_000;
    harness.clock.advance_ms(day_ms);
    revoked.cookies.insert("tikk_session".to_owned(), revoked_cookie);
    assert_eq!(revoked.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    assert_eq!(harness.store.attendance_days(revoked_view.account).await.unwrap(), 1);

    harness.clock.advance_ms(20 * day_ms);
    assert_eq!(abs_expired.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(harness.store.attendance_days(abs_view.account).await.unwrap(), 2);

    harness.clock.advance_ms((SESSION_IDLE_SECONDS - 21 * 24 * 60 * 60) * 1_000);
    assert_eq!(idle_expired.get(&format!("{}/v1/session", harness.base)).await.status(), 401);

    for step_days in [20, 20, 19] {
        harness.clock.advance_ms(step_days * day_ms);
        assert_eq!(abs_expired.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    }
    assert_eq!(harness.store.attendance_days(abs_view.account).await.unwrap(), 5);

    let remaining_to_absolute = SESSION_ABSOLUTE_SECONDS * 1_000 - (harness.now_ms() - common::START_SECS * 1_000);
    harness.clock.advance_ms(remaining_to_absolute);
    assert_eq!(abs_expired.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    assert_eq!(harness.store.attendance_days(abs_view.account).await.unwrap(), 5);

    let idle_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM account_attendance_days d JOIN identities i ON i.account_id = d.account_id WHERE i.subject = 'attendance-idle-expired'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(idle_rows, 0);
}

#[tokio::test]
async fn attendance_days_are_isolated_per_account_and_cleared_on_small_and_large_account_deletion() {
    let harness = Harness::start().await;
    let pool = pool_of(&harness).await;

    let mut small = harness.login("google", "attendance-delete-small").await;
    let mut large = harness.login("google", "attendance-delete-large").await;
    let mut keeper = harness.login("google", "attendance-keeper").await;

    let small_view: SessionView = small.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let large_view: SessionView = large.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let keeper_view: SessionView = keeper.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();

    let day_ms = 24 * 60 * 60 * 1_000;
    harness.clock.advance_ms(day_ms);
    assert_eq!(small.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(large.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(keeper.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    harness.clock.advance_ms(day_ms);
    assert_eq!(keeper.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    assert_eq!(harness.store.attendance_days(small_view.account).await.unwrap(), 2);
    assert_eq!(harness.store.attendance_days(large_view.account).await.unwrap(), 2);
    assert_eq!(harness.store.attendance_days(keeper_view.account).await.unwrap(), 3);

    sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) SELECT $1, 'layouts', 'd' || i, 1, 0, '{}', 2, i, 0 FROM n")
        .bind(large_view.account.as_bytes().as_slice())
        .execute(&pool)
        .await
        .unwrap();

    assert_eq!(small.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(large.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);

    assert_eq!(harness.store.attendance_days(small_view.account).await.unwrap(), 0);
    assert_eq!(harness.store.attendance_days(large_view.account).await.unwrap(), 0);
    assert!(recorded_days(&pool, small_view.account).await.is_empty());
    assert!(recorded_days(&pool, large_view.account).await.is_empty());
    assert_eq!(harness.store.attendance_days(keeper_view.account).await.unwrap(), 3);
    assert_eq!(recorded_days(&pool, keeper_view.account).await.len(), 3);
}
