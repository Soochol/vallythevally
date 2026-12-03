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
