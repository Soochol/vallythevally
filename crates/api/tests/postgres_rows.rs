mod common;

use api::store::AccountSlot;
use contract::device::DeviceKeyFingerprint;
use contract::session::LoginProvider;

#[tokio::test]
async fn corrupt_postgres_rows_surface_as_errors_instead_of_disappearing() {
    let (store, url) = common::fresh_store_with_url().await;
    let Some(url) = url else { return };
    let AccountSlot::Created(account) = store.account_for_identity(LoginProvider::Google, "corrupt", 1, 10).await.unwrap() else { panic!() };
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let id = account.as_bytes().as_slice();
    sqlx::query("INSERT INTO device_keys (account_id, fingerprint, public_key, registered_at_ms) VALUES ($1, $2, $3, 0)").bind(id).bind([9u8; 32].as_slice()).bind([1u8; 3].as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO accumulate_leases (account_id, device_key, envelope, expires_at_ms, granted_at_ms) VALUES ($1, $2, 'x', 1, 0)").bind(id).bind([1u8; 3].as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO accumulate_runs (account_id, rule_id, run_date, at_ms, reply) VALUES ($1, 'bad id!', '20270101', 0, '{}'::jsonb)").bind(id).execute(&pool).await.unwrap();
    assert!(store.device_key(account, DeviceKeyFingerprint::from_bytes([9; 32])).await.is_err());
    assert!(store.lease(account).await.is_err());
    assert!(store.accumulate_runs(account, 10).await.is_err());
}

#[tokio::test]
async fn a_gateway_audit_whose_chain_append_fails_leaves_no_mirrored_order_row() {
    use contract::audit::AuditEvent;
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
    let (store, url) = common::fresh_store_with_url().await;
    let Some(url) = url else { return };
    let AccountSlot::Created(account) = store.account_for_identity(LoginProvider::Google, "mirror", 1, 10).await.unwrap() else { panic!() };
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    sqlx::query("UPDATE accounts SET audit_head = $1 WHERE id = $2").bind([1u8; 3].as_slice()).bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    let command = OrderCommand::Place { target: BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: contract::SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 };
    let event = AuditEvent::OrderIntent { idempotency_key: IdempotencyKey::parse("gateway-intent-0000001").unwrap(), command };
    assert!(store.record_gateway_audit(account, 20, None, event).await.is_err());
    assert_eq!(store.order_rows_of(account).await.unwrap(), 0, "감사 사슬 기록이 실패하면 미러 행도 남지 않는다");
}

#[tokio::test]
async fn concurrent_first_vault_uploads_write_once_and_the_rest_conflict_with_the_winner() {
    use api::store::VaultBlobWrite;
    use contract::vault_blob::{VaultBlob, VaultKdf};
    let (store, _) = common::fresh_store_with_url().await;
    let AccountSlot::Created(account) = store.account_for_identity(LoginProvider::Google, "racer", 1, 10).await.unwrap() else { panic!() };
    let blob = |ciphertext: String| VaultBlob { format: 1, version: 1, kdf: VaultKdf::Pbkdf2Sha256 { iterations: 600_000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA".into(), iv: "AAAAAAAAAAAAAAAA".into(), ciphertext };
    let writes = (0..20).map(|index| {
        let store = store.clone();
        let blob = blob(format!("Y2lwaGVy{index:02}"));
        tokio::spawn(async move { (blob.clone(), store.put_vault_blob(account, 0, blob, 5).await.unwrap()) })
    });
    let results: Vec<(VaultBlob, VaultBlobWrite)> = futures_util::future::join_all(writes).await.into_iter().map(Result::unwrap).collect();
    let winners: Vec<&VaultBlob> = results.iter().filter(|(_, write)| matches!(write, VaultBlobWrite::Written)).map(|(blob, _)| blob).collect();
    assert_eq!(winners.len(), 1, "같은 판 번호 0에서 올린 첫 업로드는 하나만 이긴다");
    let stored = store.vault_blob(account).await.unwrap().unwrap().blob;
    assert_eq!(&stored, winners[0]);
    assert!(results.iter().filter(|(_, write)| !matches!(write, VaultBlobWrite::Written)).all(|(_, write)| matches!(write, VaultBlobWrite::Conflict(Some(latest)) if latest.blob == stored)));
}

#[tokio::test]
async fn heatmap_catalog_publishes_are_serialized_append_only_and_atomic() {
    use api::store::{CatalogPublishOutcome, CatalogPublisher};
    use contract::SymbolCode;
    use contract::heatmap_catalog::CatalogTheme;

    let (store, url) = common::fresh_store_with_url().await;
    let AccountSlot::Created(account) = store.account_for_identity(LoginProvider::Google, "catalog-racer", 1, 10).await.unwrap() else { panic!() };
    let writes = (0..20).map(|index| {
        let store = store.clone();
        let themes = vec![CatalogTheme { id: format!("t-{index}"), name: format!("테마{index}"), symbols: vec![SymbolCode::parse("005930").unwrap()] }];
        tokio::spawn(async move {
            (
                themes.clone(),
                store
                    .publish_heatmap_catalog(0, themes, Some(format!("시도 {index}")), CatalogPublisher::Session { account, device_key: None }, 100 + index)
                    .await
                    .unwrap(),
            )
        })
    });
    let results: Vec<(Vec<CatalogTheme>, CatalogPublishOutcome)> = futures_util::future::join_all(writes).await.into_iter().map(Result::unwrap).collect();
    let winners: Vec<&Vec<CatalogTheme>> = results
        .iter()
        .filter(|(_, outcome)| matches!(outcome, CatalogPublishOutcome::Published(_)))
        .map(|(themes, _)| themes)
        .collect();
    assert_eq!(winners.len(), 1, "버전 0에서의 첫 게시는 하나만 이긴다");
    let current = store.heatmap_catalog().await.unwrap();
    assert_eq!((current.version, &current.themes), (1, winners[0]));
    assert!(results.iter().filter(|(_, outcome)| !matches!(outcome, CatalogPublishOutcome::Published(_))).all(|(_, outcome)| matches!(outcome, CatalogPublishOutcome::Conflict(latest) if latest == &current)));
    assert_eq!(store.heatmap_catalog_versions().await.unwrap().len(), 1);

    let Some(url) = url else { return };
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let update_attempt = sqlx::query("UPDATE heatmap_catalog_versions SET note = 'tampered' WHERE version = 1").execute(&pool).await;
    assert!(update_attempt.is_err(), "heatmap_catalog_versions는 UPDATE를 막아야 한다");
    let delete_attempt = sqlx::query("DELETE FROM heatmap_catalog_versions WHERE version = 1").execute(&pool).await;
    assert!(delete_attempt.is_err(), "heatmap_catalog_versions는 DELETE를 막아야 한다");
    let truncate_attempt = sqlx::query("TRUNCATE TABLE heatmap_catalog_versions").execute(&pool).await;
    assert!(truncate_attempt.is_err(), "heatmap_catalog_versions는 TRUNCATE를 막아야 한다");

    sqlx::query("CREATE FUNCTION fail_catalog_version_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced_version_failure'; END; $$ LANGUAGE plpgsql")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("CREATE TRIGGER fail_catalog_version_insert BEFORE INSERT ON heatmap_catalog_versions FOR EACH ROW EXECUTE FUNCTION fail_catalog_version_insert()")
        .execute(&pool)
        .await
        .unwrap();
    let aborted = store
        .publish_heatmap_catalog(1, vec![CatalogTheme { id: "t-fail".into(), name: "롤백".into(), symbols: vec![SymbolCode::parse("000660").unwrap()] }], None, CatalogPublisher::Cli, 999)
        .await;
    assert!(aborted.is_err(), "이력 insert 실패 시 게시는 오류여야 한다");
    sqlx::query("DROP TRIGGER fail_catalog_version_insert ON heatmap_catalog_versions").execute(&pool).await.unwrap();
    sqlx::query("DROP FUNCTION fail_catalog_version_insert()").execute(&pool).await.unwrap();
    assert_eq!(store.heatmap_catalog().await.unwrap(), current, "이력 insert 실패 시 싱글톤도 롤백되어야 한다");
    assert_eq!(store.heatmap_catalog_versions().await.unwrap().len(), 1);
}
