use crate::common;

use common::{Browser, Device, Harness, answer, switched_from_alice_to_bob};
use contract::vault_blob::{VAULT_BLOB_READS_PER_HOUR, VAULT_BLOB_SIGNATURE_HEADER, VAULT_BLOB_SIGNED_AT_HEADER, VaultBlob, VaultBlobDelete, VaultBlobPut, VaultKdf, vault_blob_read_signing_input};
use reqwest::Method;

const SALT: &str = "AAAAAAAAAAAAAAAAAAAAAA";
const IV: &str = "AAAAAAAAAAAAAAAA";

fn blob(version: u64, ciphertext: &str) -> VaultBlob {
    VaultBlob { format: 1, version, kdf: VaultKdf::Argon2id { memory_kib: 65_536, iterations: 3, parallelism: 1 }, salt: SALT.into(), iv: IV.into(), ciphertext: ciphertext.into() }
}

struct Signed {
    browser: Browser,
    device: Device,
}

impl Signed {
    async fn new(harness: &Harness, provider: &str, subject: &str) -> Signed {
        let mut browser = harness.login(provider, subject).await;
        let device = Device::new();
        assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
        Signed { browser, device }
    }

    fn put_body(&self, at_ms: i64, read_version: u64, blob: VaultBlob) -> String {
        let signature = self.device.sign(&VaultBlobPut::signing_input(read_version, &blob, at_ms));
        serde_json::to_string(&VaultBlobPut { read_version, blob, signed_at_ms: at_ms, signature }).unwrap()
    }

    fn delete_body(&self, at_ms: i64, read_version: u64) -> String {
        let signature = self.device.sign(&VaultBlobDelete::signing_input(read_version, at_ms));
        serde_json::to_string(&VaultBlobDelete { read_version, signed_at_ms: at_ms, signature }).unwrap()
    }

    async fn put(&mut self, at_ms: i64, read_version: u64, blob: VaultBlob) -> reqwest::Response {
        let body = self.put_body(at_ms, read_version, blob);
        self.browser.send(Method::PUT, "/v1/vault-blob", &body).await
    }

    async fn delete(&mut self, at_ms: i64, read_version: u64) -> reqwest::Response {
        let body = self.delete_body(at_ms, read_version);
        self.browser.send(Method::DELETE, "/v1/vault-blob", &body).await
    }

    async fn get(&mut self, at_ms: i64) -> reqwest::Response {
        let signature = self.device.sign(&vault_blob_read_signing_input(at_ms)).to_base64url();
        self.browser.get_signed("/v1/vault-blob", &[(VAULT_BLOB_SIGNED_AT_HEADER, at_ms.to_string()), (VAULT_BLOB_SIGNATURE_HEADER, signature)]).await
    }
}

async fn audit_actions(browser: &mut Browser, base: &str) -> Vec<String> {
    let page: serde_json::Value = browser.get(&format!("{base}/v1/audit")).await.json().await.unwrap();
    page["records"].as_array().unwrap().iter().filter_map(|record| {
        let entry: serde_json::Value = serde_json::from_str(record["entry"].as_str()?).ok()?;
        (entry["event"]["type"] == "vault_sync").then(|| entry["event"]["action"].as_str().unwrap().to_owned())
    }).collect()
}

#[tokio::test]
async fn a_blob_is_one_row_per_account_overwritten_in_place_and_gone_when_turned_off() {
    let harness = Harness::start().await;
    let mut alice = Signed::new(&harness, "google", "alice").await;
    let now = harness.now_ms();
    assert_eq!(alice.get(now).await.status(), 404);
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 0, "켜지 않은 계정은 행이 없다");

    assert_eq!(alice.put(now + 1, 0, blob(1, "Zmlyc3Q")).await.status(), 200);
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 1);
    let stale = alice.put(now + 2, 0, blob(1, "c2Vjb25k")).await;
    assert_eq!(stale.status(), 409);
    let stale: serde_json::Value = stale.json().await.unwrap();
    assert_eq!((stale["code"].as_str(), stale["latestVersion"].as_u64()), (Some("version_conflict"), Some(1)));

    assert_eq!(alice.put(now + 3, 1, blob(2, "c2Vjb25k")).await.status(), 200);
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 1, "덮어써도 계정당 한 행이다");
    let served: serde_json::Value = alice.get(now + 4).await.json().await.unwrap();
    assert_eq!((served["blob"]["version"].as_u64(), served["blob"]["ciphertext"].as_str()), (Some(2), Some("c2Vjb25k")));
    assert!(!serde_json::to_string(&harness.store.vault_blob(served_account(&harness, &mut alice).await).await.unwrap()).unwrap().contains("Zmlyc3Q"), "옛 암호문이 남지 않는다");

    let mut bob = Signed::new(&harness, "naver", "bob").await;
    assert_eq!(bob.get(now + 5).await.status(), 404, "다른 계정의 묶음은 보이지 않는다");

    assert_eq!(alice.delete(now + 6, 1).await.status(), 409);
    assert_eq!(alice.delete(now + 7, 2).await.status(), 204);
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 0, "끄면 행이 없다");
    assert_eq!(audit_actions(&mut alice.browser, &harness.base).await, vec!["enabled", "uploaded", "downloaded", "disabled"]);
}

async fn served_account(harness: &Harness, signed: &mut Signed) -> contract::ticket::AccountId {
    let session: serde_json::Value = signed.browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    contract::ticket::AccountId::from_base64url(session["account"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn weak_or_malformed_blobs_and_unsigned_requests_are_refused() {
    let harness = Harness::start().await;
    let mut alice = Signed::new(&harness, "google", "alice").await;
    let now = harness.now_ms();
    let weak = VaultBlob { kdf: VaultKdf::Pbkdf2Sha256 { iterations: 599_999 }, ..blob(1, "eA") };
    let thin = VaultBlob { kdf: VaultKdf::Argon2id { memory_kib: 65_535, iterations: 3, parallelism: 1 }, ..blob(1, "eA") };
    let short_salt = VaultBlob { salt: "AAAA".into(), ..blob(1, "eA") };
    for (offset, bad) in [weak, thin, short_salt, blob(2, "eA"), blob(1, "")].into_iter().enumerate() {
        assert_eq!(alice.put(now + offset as i64, 0, bad).await.status(), 400);
    }
    let forged = VaultBlobPut { read_version: 0, blob: blob(1, "eA"), signed_at_ms: now + 10, signature: alice.device.sign("다른 글") };
    assert_eq!(alice.browser.send(Method::PUT, "/v1/vault-blob", &serde_json::to_string(&forged).unwrap()).await.status(), 401);
    assert_eq!(alice.put(now + 11, 0, blob(1, &"A".repeat(20_000))).await.status(), 413);
    assert_eq!(alice.browser.get_signed("/v1/vault-blob", &[]).await.status(), 401);
    assert_eq!(alice.put(now + 12, 0, blob(1, "eA")).await.status(), 200);
    let replayed = alice.put(now + 12, 1, blob(2, "eA")).await;
    assert_eq!(replayed.status(), 409);
    let replayed: serde_json::Value = replayed.json().await.unwrap();
    assert_eq!(replayed["code"], "replayed_signature", "같은 서명 시각은 다시 쓰지 못한다");
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 1);
}

#[tokio::test]
async fn downloads_are_limited_per_account_per_hour_and_rows_go_with_the_account() {
    let harness = Harness::start().await;
    let mut alice = Signed::new(&harness, "google", "alice").await;
    let start = harness.now_ms();
    assert_eq!(alice.put(start, 0, blob(1, "eA")).await.status(), 200);
    for index in 0..VAULT_BLOB_READS_PER_HOUR {
        harness.clock.advance_ms(10);
        assert_eq!(alice.get(harness.now_ms()).await.status(), 200, "{index}");
    }
    harness.clock.advance_ms(10);
    let limited = alice.get(harness.now_ms()).await;
    assert_eq!(limited.status(), 429);
    let limited_body: serde_json::Value = limited.json().await.unwrap();
    assert_eq!(limited_body["code"], "vault_reads_exhausted");
    harness.clock.advance_ms(3_600_000);
    assert_eq!(alice.get(harness.now_ms()).await.status(), 200);
    assert_eq!(alice.browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 0, "계정을 지우면 묶음도 지운다");
}

#[tokio::test]
async fn a_version_conflict_never_carries_the_blob() {
    let harness = Harness::start().await;
    let mut victim = Signed::new(&harness, "google", "alice").await;
    let now = harness.now_ms();
    assert_eq!(victim.put(now, 0, blob(1, "c2VjcmV0")).await.status(), 200);
    let mut thief = Signed::new(&harness, "google", "alice").await;
    for reply in [thief.put(now + 1, 999, blob(1000, "eA")).await, thief.delete(now + 2, 999).await] {
        assert_eq!(reply.status(), 409);
        let body: serde_json::Value = reply.json().await.unwrap();
        assert_eq!(body, serde_json::json!({ "code": "version_conflict", "latestVersion": 1 }));
    }
}

#[tokio::test]
async fn a_download_records_only_the_kind_of_device_that_made_it() {
    let harness = Harness::start().await;
    let mut alice = Signed::new(&harness, "google", "alice").await;
    let now = harness.now_ms();
    assert_eq!(alice.put(now, 0, blob(1, "eA")).await.status(), 200);
    let at_ms = now + 1;
    let user_agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
    let signature = alice.device.sign(&vault_blob_read_signing_input(at_ms)).to_base64url();
    let headers = [(VAULT_BLOB_SIGNED_AT_HEADER, at_ms.to_string()), (VAULT_BLOB_SIGNATURE_HEADER, signature), ("user-agent", user_agent.to_owned())];
    assert_eq!(alice.browser.get_signed("/v1/vault-blob", &headers).await.status(), 200);
    let page: serde_json::Value = alice.browser.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
    let text = page["records"].as_array().unwrap().last().unwrap()["entry"].as_str().unwrap().to_owned();
    let entry: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(entry["event"], serde_json::json!({ "type": "vault_sync", "action": "downloaded", "device": { "os": "windows", "app": "chrome" } }));
    assert!(!text.contains("158"), "판 번호는 남기지 않는다");
}

#[test]
fn request_types_have_no_password_or_verifier_field() {
    let put = serde_json::to_value(VaultBlobPut { read_version: 0, blob: blob(1, "eA"), signed_at_ms: 0, signature: Device::new().sign("x") }).unwrap();
    let delete = serde_json::to_value(VaultBlobDelete { read_version: 0, signed_at_ms: 0, signature: Device::new().sign("x") }).unwrap();
    fn names(value: &serde_json::Value, out: &mut Vec<String>) {
        if let Some(map) = value.as_object() {
            for (name, inner) in map {
                out.push(name.to_lowercase());
                names(inner, out);
            }
        }
    }
    let mut fields = Vec::new();
    names(&put, &mut fields);
    names(&delete, &mut fields);
    assert!(fields.iter().all(|name| !["password", "passphrase", "verifier", "hash", "key"].iter().any(|banned| name.contains(banned))), "{fields:?}");
}

#[tokio::test]
async fn vault_signatures_do_not_collide_with_ticket_signatures_and_missing_blobs_do_not_use_the_download_budget() {
    let harness = Harness::start().await;
    let mut alice = Signed::new(&harness, "google", "alice").await;
    let now = harness.now_ms();
    let ticket = alice.device.ticket_request(contract::ticket::Audience::Rt, now);
    assert_eq!(alice.browser.post("/v1/tickets", &ticket).await.status(), 200);
    for index in 0..=VAULT_BLOB_READS_PER_HOUR {
        assert_eq!(alice.get(now + index as i64).await.status(), 404, "없는 묶음 확인은 한도를 쓰지 않는다");
    }
    assert_eq!(alice.put(now + 100, 0, blob(1, "eA")).await.status(), 200);
    assert_eq!(alice.get(now + 101).await.status(), 200);
    let mut bob = Signed::new(&harness, "naver", "bob").await;
    let same = harness.now_ms() + 500;
    assert_eq!(bob.browser.post("/v1/tickets", &bob.device.ticket_request(contract::ticket::Audience::Rt, same)).await.status(), 200);
    assert_eq!(bob.put(same, 0, blob(1, "eA")).await.status(), 200, "같은 시각의 입장권 서명과 부딪히지 않는다");
}

async fn switched_with_one_device(harness: &Harness) -> (Signed, String, String) {
    let (browser, alice, bob) = switched_from_alice_to_bob(harness).await;
    let mut signed = Signed { browser, device: Device::new() };
    assert_eq!(signed.browser.post("/v1/device-key", &signed.device.binding(harness.now_ms())).await.status(), 200);
    (signed, alice, bob)
}

async fn stored_ciphertext(signed: &mut Signed, at_ms: i64) -> String {
    let served: serde_json::Value = signed.get(at_ms).await.json().await.unwrap();
    served["blob"]["ciphertext"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_screen_opened_by_another_account_cannot_overwrite_the_signed_in_blob() {
    let harness = Harness::start().await;
    let (mut signed, alice, bob) = switched_with_one_device(&harness).await;
    let now = harness.now_ms();
    assert_eq!(signed.put(now + 1, 0, blob(1, "Ym9i")).await.status(), 200);

    let overwrite = signed.put_body(now + 2, 1, blob(2, "YWxpY2U"));
    assert_eq!(answer(signed.browser.send_for_screen(Method::PUT, "/v1/vault-blob", &overwrite, &alice).await).await, (409, "account_changed".to_owned()));
    assert_eq!(stored_ciphertext(&mut signed, now + 3).await, "Ym9i");

    let own = signed.put_body(now + 4, 1, blob(2, "Ym9iMg"));
    assert_eq!(signed.browser.send_for_screen(Method::PUT, "/v1/vault-blob", &own, &bob).await.status(), 200);
    assert_eq!(stored_ciphertext(&mut signed, now + 5).await, "Ym9iMg");
}

#[tokio::test]
async fn a_screen_opened_by_another_account_cannot_delete_the_signed_in_blob() {
    let harness = Harness::start().await;
    let (mut signed, alice, bob) = switched_with_one_device(&harness).await;
    let now = harness.now_ms();
    assert_eq!(signed.put(now + 1, 0, blob(1, "Ym9i")).await.status(), 200);

    let removal = signed.delete_body(now + 2, 1);
    assert_eq!(answer(signed.browser.send_for_screen(Method::DELETE, "/v1/vault-blob", &removal, &alice).await).await, (409, "account_changed".to_owned()));
    assert_eq!(stored_ciphertext(&mut signed, now + 3).await, "Ym9i");

    let own = signed.delete_body(now + 4, 1);
    assert_eq!(signed.browser.send_for_screen(Method::DELETE, "/v1/vault-blob", &own, &bob).await.status(), 204);
    assert_eq!(harness.store.vault_blob_rows().await.unwrap(), 0);
}
