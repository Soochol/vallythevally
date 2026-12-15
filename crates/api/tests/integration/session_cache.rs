use crate::common;

use api::store::{SESSION_ABSOLUTE_SECONDS, SESSION_CACHE_SECONDS, SESSION_IDLE_SECONDS, SessionCacheStats};
use common::{Device, Harness};
use contract::session::SessionView;
use contract::ticket::Audience;
use reqwest::Method;
use sha2::{Digest, Sha256};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};

fn delta(before: SessionCacheStats, after: SessionCacheStats) -> SessionCacheStats {
    SessionCacheStats { hits: after.hits - before.hits, misses: after.misses - before.misses }
}

fn token_hash(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

#[tokio::test]
async fn repeated_session_reads_hit_the_cache() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "cache-hits").await;
    let before = harness.store.session_cache_stats();
    for _ in 0..5 {
        let response = browser.get(&format!("{}/v1/session", harness.base)).await;
        assert_eq!(response.status(), 200);
    }
    assert_eq!(delta(before, harness.store.session_cache_stats()), SessionCacheStats { hits: 4, misses: 1 });
}

#[tokio::test]
async fn cached_session_expires_after_ten_seconds() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "cache-ttl").await;
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    harness.clock.advance_ms((SESSION_CACHE_SECONDS - 1) * 1_000);
    let before_hit = harness.store.session_cache_stats();
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(delta(before_hit, harness.store.session_cache_stats()), SessionCacheStats { hits: 1, misses: 0 });

    harness.clock.advance_ms(1_000);
    let before_miss = harness.store.session_cache_stats();
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(delta(before_miss, harness.store.session_cache_stats()), SessionCacheStats { hits: 0, misses: 1 });
}

#[tokio::test]
async fn logout_invalidates_cached_session_immediately_without_advancing_clock() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "cache-logout").await;
    let cookie = browser.cookies.get("tikk_session").unwrap().clone();
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    assert_eq!(browser.post("/v1/session/logout", "{}").await.status(), 204);
    browser.cookies.insert("tikk_session".to_owned(), cookie);
    assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
}

#[tokio::test]
async fn deleting_small_and_large_accounts_invalidates_other_device_sessions_immediately() {
    let harness = Harness::start().await;

    let mut small_a = harness.login("google", "cache-delete-small").await;
    let mut small_b = harness.login("google", "cache-delete-small").await;
    assert_eq!(small_b.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(small_a.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(small_b.get(&format!("{}/v1/session", harness.base)).await.status(), 401);

    let mut large_a = harness.login("google", "cache-delete-large").await;
    let mut large_b = harness.login("google", "cache-delete-large").await;
    let view: SessionView = large_b.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(harness.database.sqlite_path().unwrap()).foreign_keys(true)).await.unwrap();
    sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) SELECT $1, 'layouts', 'd' || i, 1, 0, '{}', 2, i, 0 FROM n")
        .bind(view.account.as_bytes().as_slice())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(large_b.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(large_a.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(large_b.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
}

#[tokio::test]
async fn binding_device_key_invalidates_cached_session_immediately() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "cache-device-bind").await;
    let initial: SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert!(!initial.device_key_bound);

    let device = Device::new();
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    assert_eq!(browser.post("/v1/tickets", &device.ticket_request(Audience::Rt, harness.now_ms())).await.status(), 200);
}

#[tokio::test]
async fn profile_update_invalidates_all_cached_sessions_for_the_account() {
    let harness = Harness::start().await;
    harness.idp.set_nickname("초기별명");
    let mut device_a = harness.login("naver", "cache-profile").await;
    let mut device_b = harness.login("naver", "cache-profile").await;
    let first_a: SessionView = device_a.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let first_b: SessionView = device_b.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!((first_a.nickname.as_deref(), first_b.nickname.as_deref()), (Some("초기별명"), Some("초기별명")));

    harness.idp.set_nickname("바뀐별명");
    harness.login("naver", "cache-profile").await;

    let updated_a: SessionView = device_a.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let updated_b: SessionView = device_b.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!((updated_a.nickname.as_deref(), updated_b.nickname.as_deref()), (Some("바뀐별명"), Some("바뀐별명")));
}

#[tokio::test]
async fn cached_session_expires_at_idle_limit_and_after_purge() {
    let harness = Harness::start().await;
    let mut idle_browser = harness.login("google", "cache-idle-expiry").await;
    let mut abs_browser = harness.login("google", "cache-abs-within-ttl").await;
    let mut purge_browser = harness.login("google", "cache-purge-within-ttl").await;
    let idle_cookie = idle_browser.cookies.get("tikk_session").unwrap().clone();
    assert_eq!(idle_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    let day_ms = 24 * 60 * 60 * 1_000;
    harness.clock.advance_ms(20 * day_ms);
    assert_eq!(abs_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(purge_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    harness.clock.advance_ms(SESSION_IDLE_SECONDS * 1_000 - 20 * day_ms);
    assert_eq!(idle_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(harness.database.sqlite_path().unwrap()).foreign_keys(true)).await.unwrap();
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE token_hash = $1").bind(token_hash(&idle_cookie).as_slice()).fetch_one(&pool).await.unwrap();
    assert_eq!(remaining, 0);

    for step_days in [15, 25] {
        harness.clock.advance_ms(step_days * day_ms);
        assert_eq!(abs_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
        assert_eq!(purge_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    }

    harness.clock.advance_ms((SESSION_ABSOLUTE_SECONDS - SESSION_IDLE_SECONDS - 40 * 24 * 60 * 60 - 5) * 1_000);
    assert_eq!(abs_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(purge_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 200);

    harness.clock.advance_ms(5_000);
    assert_eq!(abs_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    harness.store.purge_expired(harness.now_ms() / 1000).await.unwrap();
    assert_eq!(purge_browser.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
}

#[tokio::test]
async fn unknown_tokens_never_enter_session_cache() {
    let harness = Harness::start().await;
    let before = harness.store.session_cache_stats();
    let mut browser = harness.browser();
    for index in 0..100 {
        browser.cookies.insert("tikk_session".to_owned(), format!("unknown-session-token-padd-{index:016}"));
        assert_eq!(browser.get(&format!("{}/v1/session", harness.base)).await.status(), 401);
    }
    assert_eq!(harness.store.session_cache_len(), 0);
    assert_eq!(delta(before, harness.store.session_cache_stats()), SessionCacheStats { hits: 0, misses: 100 });
}

#[tokio::test]
async fn full_session_cache_still_serves_new_sessions() {
    let harness = Harness::start().await;
    let mut seed = harness.login("google", "cache-cap-owner").await;
    let view: SessionView = seed.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(harness.database.sqlite_path().unwrap()).foreign_keys(true)).await.unwrap();
    let now = harness.now_ms() / 1000;
    let mut tx = pool.begin().await.unwrap();
    let mut tokens = Vec::with_capacity(8192);
    for index in 0..8192 {
        let token = format!("cap-session-token-padding-value-{index:011}");
        let hash = token_hash(&token);
        sqlx::query("INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) VALUES ($1, $2, $3, $3)")
            .bind(hash.as_slice())
            .bind(view.account.as_bytes().as_slice())
            .bind(now)
            .execute(&mut *tx)
            .await
            .unwrap();
        tokens.push(token);
    }
    tx.commit().await.unwrap();
    for token in &tokens {
        assert!(harness.store.touch_session(token, now).await.unwrap().is_some());
    }
    assert_eq!(harness.store.session_cache_len(), 8192);

    let mut extra = harness.login("google", "cache-cap-extra").await;
    assert_eq!(extra.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
    assert_eq!(harness.store.session_cache_len(), 8192);
}
