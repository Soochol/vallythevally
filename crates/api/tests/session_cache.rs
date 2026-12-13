mod common;

use api::store::SessionCacheStats;
use common::Harness;

#[tokio::test]
async fn repeated_session_reads_hit_the_cache() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "cache-hits").await;
    let before = harness.store.session_cache_stats();
    for _ in 0..5 {
        let response = browser.get(&format!("{}/v1/session", harness.base)).await;
        assert_eq!(response.status(), 200);
    }
    let after = harness.store.session_cache_stats();
    assert_eq!(
        SessionCacheStats { hits: after.hits - before.hits, misses: after.misses - before.misses },
        SessionCacheStats { hits: 4, misses: 1 }
    );
}
