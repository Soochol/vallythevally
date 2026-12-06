mod common;

use api::store::{KeyOwnerClaimOutcome, KeyOwnerRequest};
use common::{Browser, Device, Harness, INTERNAL_TOKEN};
use contract::Broker;
use contract::audit::{AuditEvent, AuditPage};
use contract::key_owner::{KEY_OWNER_STALE_AFTER_MS, KeyOwnerChange, KeyOwnerClaim, KeyOwnerClaimed, KeyOwnerConflict, KeyOwnerErrorCode, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace, KeyOwnerView};
use contract::session::{ApiErrorBody, SessionView};
use contract::ticket::AccountId;
use reqwest::Method;
use serde_json::{Value, json};

const KEY: &str = "0000000000000000000000000000000000000000000000000000000000000000";

fn holder(digit: char) -> KeyOwnerHolder {
    KeyOwnerHolder::parse(&digit.to_string().repeat(32)).unwrap()
}

fn key(text: &str) -> KeyOwnerFingerprint {
    KeyOwnerFingerprint::parse(text).unwrap()
}

struct Seat {
    browser: Browser,
    device: Device,
    account: AccountId,
}

async fn seat(harness: &Harness, subject: &str) -> Seat {
    let device = Device::new();
    let mut browser = harness.login("google", subject).await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    let url = format!("{}/v1/session", browser.base);
    let view: SessionView = browser.get(&url).await.json().await.unwrap();
    Seat { browser, device, account: view.account }
}

struct Claim<'a> {
    fingerprint: &'a str,
    place: KeyOwnerPlace,
    holder: KeyOwnerHolder,
    takeover: bool,
}

fn claim_for<'a>(holder: KeyOwnerHolder) -> Claim<'a> {
    Claim { fingerprint: KEY, place: KeyOwnerPlace::Web, holder, takeover: false }
}

impl Seat {
    fn signed_claim(&self, claim: &Claim<'_>, signed_at_ms: i64) -> String {
        let fingerprint = key(claim.fingerprint);
        let signature = self.device.sign(&KeyOwnerClaim::signing_input(Broker::Kiwoom, &fingerprint, claim.place, &claim.holder, claim.takeover, signed_at_ms));
        serde_json::to_string(&KeyOwnerClaim { broker: Broker::Kiwoom, key_fingerprint: fingerprint, place: claim.place, holder: claim.holder.clone(), takeover: claim.takeover, signed_at_ms, signature }).unwrap()
    }

    async fn claim(&mut self, harness: &Harness, claim: Claim<'_>) -> reqwest::Response {
        let body = self.signed_claim(&claim, harness.now_ms());
        self.browser.post("/v1/key-owners/claim", &body).await
    }

    async fn beat(&mut self, path: &str, fingerprint: &str, holder: &KeyOwnerHolder) -> reqwest::Response {
        let body = json!({ "broker": "kiwoom", "keyFingerprint": fingerprint, "holder": holder.as_str() }).to_string();
        self.browser.post(path, &body).await
    }

    async fn owners(&mut self) -> Vec<KeyOwnerView> {
        let url = format!("{}/v1/key-owners", self.browser.base);
        let response = self.browser.get(&url).await;
        assert_eq!(response.status(), 200);
        response.json().await.unwrap()
    }

    async fn audit_events(&mut self) -> (Vec<AuditEvent>, String) {
        let url = format!("{}/v1/audit", self.browser.base);
        let response = self.browser.get(&url).await;
        let text = response.text().await.unwrap();
        let page: AuditPage = serde_json::from_str(&text).unwrap();
        (page.records.iter().map(|record| record.entry().unwrap().event).collect(), text)
    }
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

async fn conflict(response: reqwest::Response) -> (u16, KeyOwnerConflict) {
    (response.status().as_u16(), response.json().await.unwrap())
}

async fn owned(response: reqwest::Response) {
    assert_eq!(response.status(), 200);
    assert_eq!(response.json::<KeyOwnerClaimed>().await.unwrap(), KeyOwnerClaimed::owned());
}

async fn internal(harness: &Harness, path: &str, token: Option<&str>, body: Value) -> reqwest::Response {
    let mut request = reqwest::Client::new().post(format!("{}{path}", harness.base)).json(&body);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    request.send().await.unwrap()
}

fn gateway_body(account: AccountId, place: &str, holder: &KeyOwnerHolder) -> Value {
    json!({ "account": account.to_base64url(), "broker": "kiwoom", "keyFingerprint": KEY, "place": place, "holder": holder.as_str(), "takeover": false })
}

#[tokio::test]
async fn claiming_an_empty_key_owns_it_and_the_same_holder_claims_again_without_change() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "idempotent").await;
    owned(seat.claim(&harness, claim_for(holder('a'))).await).await;
    let first = seat.owners().await;
    assert_eq!(first.len(), 1);
    assert_eq!((first[0].broker, first[0].place, first[0].since_ms), (Broker::Kiwoom, KeyOwnerPlace::Web, harness.now_ms()));
    harness.clock.advance_ms(5_000);
    owned(seat.claim(&harness, claim_for(holder('a'))).await).await;
    let again = seat.owners().await;
    assert_eq!(again[0].since_ms, first[0].since_ms);
    assert_eq!(again[0].beat_at_ms, harness.now_ms());
    let (events, _) = seat.audit_events().await;
    assert_eq!(events.iter().filter(|event| matches!(event, AuditEvent::KeyOwner { .. })).count(), 1);
}

#[tokio::test]
async fn another_holder_of_the_same_account_is_refused_until_it_takes_over() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "takeover").await;
    owned(seat.claim(&harness, claim_for(holder('a'))).await).await;
    harness.clock.advance_ms(1_000);
    let claimed_at = harness.now_ms() - 1_000;
    let refused = conflict(seat.claim(&harness, Claim { place: KeyOwnerPlace::App, ..claim_for(holder('b')) }).await).await;
    assert_eq!(refused, (409, KeyOwnerConflict { code: KeyOwnerErrorCode::KeyInUse, place: Some(KeyOwnerPlace::Web), since_ms: Some(claimed_at) }));
    assert_eq!(seat.beat("/v1/key-owners/beat", KEY, &holder('a')).await.status(), 200);

    owned(seat.claim(&harness, Claim { place: KeyOwnerPlace::App, takeover: true, ..claim_for(holder('b')) }).await).await;
    let outcome = conflict(seat.beat("/v1/key-owners/beat", KEY, &holder('a')).await).await;
    assert_eq!(outcome, (409, KeyOwnerConflict { code: KeyOwnerErrorCode::TakenOver, place: None, since_ms: None }));
    assert_eq!(seat.beat("/v1/key-owners/beat", KEY, &holder('b')).await.status(), 200);
    assert_eq!(seat.owners().await[0].place, KeyOwnerPlace::App);
    let (events, _) = seat.audit_events().await;
    assert!(events.iter().any(|event| matches!(event, AuditEvent::KeyOwner { change: KeyOwnerChange::TookOver, place: KeyOwnerPlace::App, .. })));
}

#[tokio::test]
async fn a_key_held_by_another_account_stays_refused_without_naming_the_holder() {
    let harness = Harness::start().await;
    let mut first = seat(&harness, "first-account").await;
    let mut second = seat(&harness, "second-account").await;
    owned(first.claim(&harness, claim_for(holder('a'))).await).await;
    for takeover in [false, true] {
        let response = second.claim(&harness, Claim { takeover, ..claim_for(holder('b')) }).await;
        assert_eq!(response.status(), 409);
        let raw: Value = response.json().await.unwrap();
        assert_eq!(raw, json!({ "code": "key_in_use" }));
    }
    assert!(second.owners().await.is_empty());
    assert_eq!(first.owners().await.len(), 1);
    assert_eq!(conflict(second.beat("/v1/key-owners/beat", KEY, &holder('a')).await).await, (409, KeyOwnerConflict { code: KeyOwnerErrorCode::NotOwner, place: None, since_ms: None }));
}

#[tokio::test]
async fn a_key_whose_last_beat_is_older_than_ninety_seconds_can_be_claimed_by_anyone() {
    let harness = Harness::start().await;
    let mut first = seat(&harness, "lapsing").await;
    let mut second = seat(&harness, "successor").await;
    owned(first.claim(&harness, claim_for(holder('a'))).await).await;
    harness.clock.advance_ms(KEY_OWNER_STALE_AFTER_MS - 1_000);
    assert_eq!(second.claim(&harness, claim_for(holder('b'))).await.status(), 409);
    harness.clock.advance_ms(2_000);
    owned(second.claim(&harness, claim_for(holder('b'))).await).await;

    let (first_events, _) = first.audit_events().await;
    assert!(first_events.iter().any(|event| matches!(event, AuditEvent::KeyOwner { change: KeyOwnerChange::Stale, place: KeyOwnerPlace::Web, .. })));
    let (second_events, _) = second.audit_events().await;
    assert!(second_events.iter().any(|event| matches!(event, AuditEvent::KeyOwner { change: KeyOwnerChange::Claimed, .. })));
    assert_eq!(conflict(first.beat("/v1/key-owners/beat", KEY, &holder('a')).await).await, (409, KeyOwnerConflict { code: KeyOwnerErrorCode::NotOwner, place: None, since_ms: None }));
}

#[tokio::test]
async fn a_beat_extends_the_hold_and_a_release_frees_the_key_at_once() {
    let harness = Harness::start().await;
    let mut first = seat(&harness, "beating").await;
    let mut second = seat(&harness, "waiting").await;
    owned(first.claim(&harness, claim_for(holder('a'))).await).await;
    let claimed_at = harness.now_ms();
    harness.clock.advance_ms(60_000);
    assert_eq!(first.beat("/v1/key-owners/beat", KEY, &holder('a')).await.status(), 200);
    assert_eq!(first.owners().await[0].beat_at_ms, claimed_at + 60_000);
    harness.clock.advance_ms(60_000);
    assert_eq!(second.claim(&harness, claim_for(holder('b'))).await.status(), 409);

    assert_eq!(first.beat("/v1/key-owners/release", KEY, &holder('b')).await.status(), 204);
    assert_eq!(first.owners().await.len(), 1, "주인이 아닌 holder의 release는 아무 일도 하지 않는다");
    assert_eq!(first.beat("/v1/key-owners/release", KEY, &holder('a')).await.status(), 204);
    assert!(first.owners().await.is_empty());
    assert_eq!(first.beat("/v1/key-owners/release", KEY, &holder('a')).await.status(), 204);
    owned(second.claim(&harness, claim_for(holder('b'))).await).await;
    let (events, _) = first.audit_events().await;
    assert!(events.iter().any(|event| matches!(event, AuditEvent::KeyOwner { change: KeyOwnerChange::Released, .. })));
}

#[tokio::test]
async fn a_claim_needs_a_fresh_valid_device_signature_a_device_key_and_the_same_origin() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "signing").await;
    let claim = claim_for(holder('a'));

    let forger = Device::new();
    let forged = KeyOwnerClaim { signature: forger.sign("tikk-key-owner-claim-v1\nforged"), ..serde_json::from_str(&seat.signed_claim(&claim, harness.now_ms())).unwrap() };
    let response = seat.browser.post("/v1/key-owners/claim", &serde_json::to_string(&forged).unwrap()).await;
    assert_eq!(error_code(response).await, (401, "bad_signature".to_owned()));

    let tampered = seat.signed_claim(&Claim { takeover: false, ..claim_for(holder('a')) }, harness.now_ms()).replace("\"takeover\":false", "\"takeover\":true");
    assert_eq!(error_code(seat.browser.post("/v1/key-owners/claim", &tampered).await).await, (401, "bad_signature".to_owned()));

    let old = seat.signed_claim(&claim, harness.now_ms() - 31_000);
    assert_eq!(error_code(seat.browser.post("/v1/key-owners/claim", &old).await).await, (401, "stale_signature".to_owned()));

    let signed = seat.signed_claim(&claim, harness.now_ms());
    let cross = seat.browser.send_from(Method::POST, "/v1/key-owners/claim", &signed, "https://attacker.example").await;
    assert_eq!(error_code(cross).await, (403, "forbidden".to_owned()));
    assert!(seat.owners().await.is_empty());

    let mut unbound = harness.login("google", "no-device").await;
    let body = seat.signed_claim(&claim, harness.now_ms());
    assert_eq!(error_code(unbound.post("/v1/key-owners/claim", &body).await).await, (409, "device_key_required".to_owned()));
    let anonymous = harness.browser().post("/v1/key-owners/claim", &body).await;
    assert_eq!(error_code(anonymous).await, (401, "unauthorized".to_owned()));
}

#[tokio::test]
async fn a_malformed_fingerprint_or_holder_or_a_gateway_seat_is_a_bad_request() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "shapes").await;
    let upper = "A".repeat(64);
    let short = "0".repeat(63);
    for bad in [upper.as_str(), short.as_str()] {
        let body = json!({ "broker": "kiwoom", "keyFingerprint": bad, "place": "web", "holder": holder('a').as_str(), "takeover": false, "signedAtMs": harness.now_ms(), "signature": "x" }).to_string();
        assert_eq!(error_code(seat.browser.post("/v1/key-owners/claim", &body).await).await, (400, "invalid_request".to_owned()));
        assert_eq!(error_code(seat.beat("/v1/key-owners/beat", bad, &holder('a')).await).await, (400, "invalid_request".to_owned()));
    }
    let gateway = seat.signed_claim(&Claim { place: KeyOwnerPlace::Gateway, ..claim_for(holder('a')) }, harness.now_ms());
    assert_eq!(error_code(seat.browser.post("/v1/key-owners/claim", &gateway).await).await, (400, "invalid_request".to_owned()));
    let short_holder = json!({ "broker": "kiwoom", "keyFingerprint": KEY, "holder": "abc" }).to_string();
    assert_eq!(error_code(seat.browser.post("/v1/key-owners/beat", &short_holder).await).await, (400, "invalid_request".to_owned()));
}

#[tokio::test]
async fn the_internal_routes_need_the_token_and_only_take_the_gateway_seat() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "gateway-conflict").await;
    let mut other = self::seat(&harness, "gateway-other").await;
    let gateway_holder = holder('c');

    let no_token = internal(&harness, "/internal/v1/key-owners/claim", None, gateway_body(seat.account, "gateway", &gateway_holder)).await;
    assert_eq!(no_token.status(), 401);
    let wrong = internal(&harness, "/internal/v1/key-owners/claim", Some("wrong-token"), gateway_body(seat.account, "gateway", &gateway_holder)).await;
    assert_eq!(wrong.status(), 401);
    let web = internal(&harness, "/internal/v1/key-owners/claim", Some(INTERNAL_TOKEN), gateway_body(seat.account, "web", &gateway_holder)).await;
    assert_eq!(error_code(web).await, (400, "invalid_request".to_owned()));
    let app = internal(&harness, "/internal/v1/key-owners/claim", Some(INTERNAL_TOKEN), gateway_body(seat.account, "app", &gateway_holder)).await;
    assert_eq!(app.status(), 400);

    owned(seat.claim(&harness, claim_for(holder('a'))).await).await;
    let refused = internal(&harness, "/internal/v1/key-owners/claim", Some(INTERNAL_TOKEN), gateway_body(seat.account, "gateway", &gateway_holder)).await;
    assert_eq!(conflict(refused).await.1.place, Some(KeyOwnerPlace::Web));
    let other_account = internal(&harness, "/internal/v1/key-owners/claim", Some(INTERNAL_TOKEN), gateway_body(other.account, "gateway", &gateway_holder)).await;
    assert_eq!(conflict(other_account).await, (409, KeyOwnerConflict { code: KeyOwnerErrorCode::KeyInUse, place: None, since_ms: None }));

    let release = internal(&harness, "/internal/v1/key-owners/release", Some(INTERNAL_TOKEN), json!({ "account": seat.account.to_base64url(), "broker": "kiwoom", "keyFingerprint": KEY, "holder": holder('a').as_str() })).await;
    assert_eq!(release.status(), 204);
    let mut claim = gateway_body(seat.account, "gateway", &gateway_holder);
    claim["takeover"] = json!(false);
    owned(internal(&harness, "/internal/v1/key-owners/claim", Some(INTERNAL_TOKEN), claim).await).await;
    let beat = json!({ "account": seat.account.to_base64url(), "broker": "kiwoom", "keyFingerprint": KEY, "holder": gateway_holder.as_str() });
    assert_eq!(internal(&harness, "/internal/v1/key-owners/beat", Some(INTERNAL_TOKEN), beat.clone()).await.status(), 204);
    let web_claim = other.claim(&harness, claim_for(holder('d'))).await;
    assert_eq!(web_claim.status(), 409);
    assert_eq!(seat.owners().await[0].place, KeyOwnerPlace::Gateway);
    assert_eq!(internal(&harness, "/internal/v1/key-owners/release", Some(INTERNAL_TOKEN), beat).await.status(), 204);
    assert!(seat.owners().await.is_empty());
}

#[tokio::test]
async fn two_simultaneous_claims_leave_exactly_one_owner() {
    let harness = Harness::start().await;
    let mut first = seat(&harness, "racer-one").await;
    let mut second = seat(&harness, "racer-two").await;
    let first_body = first.signed_claim(&claim_for(holder('a')), harness.now_ms());
    let second_body = second.signed_claim(&claim_for(holder('b')), harness.now_ms());
    let (one, two) = tokio::join!(first.browser.post("/v1/key-owners/claim", &first_body), second.browser.post("/v1/key-owners/claim", &second_body));
    let mut statuses = [one.status().as_u16(), two.status().as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    assert_eq!(first.owners().await.len() + second.owners().await.len(), 1);
}

#[tokio::test]
async fn many_simultaneous_store_claims_have_one_winner() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "store-racer").await;
    let seats: Vec<char> = "0123456789abcdef".chars().collect();
    let claims = seats.iter().map(|digit| {
        let store = harness.store.clone();
        let request = KeyOwnerRequest { account: seat.account, broker: Broker::Kiwoom, key_fingerprint: key(KEY), place: KeyOwnerPlace::Web, holder: holder(*digit), takeover: false, device_key: None };
        let now_ms = harness.now_ms();
        tokio::spawn(async move { (request.holder.clone(), store.claim_key_owner(request, now_ms).await.unwrap()) })
    });
    let results: Vec<_> = futures_util::future::join_all(claims).await.into_iter().map(Result::unwrap).collect();
    let winners: Vec<&KeyOwnerHolder> = results.iter().filter(|(_, outcome)| matches!(outcome, KeyOwnerClaimOutcome::Owned { .. })).map(|(holder, _)| holder).collect();
    assert_eq!(winners.len(), 1);
    let kept = holder(winners[0].as_str().chars().next().unwrap());
    assert_eq!(seat.beat("/v1/key-owners/beat", KEY, &kept).await.status(), 200);
}

#[tokio::test]
async fn deleting_an_account_removes_its_key_owner_rows() {
    let harness = Harness::start().await;
    let mut leaving = seat(&harness, "leaving").await;
    let mut staying = seat(&harness, "staying").await;
    owned(leaving.claim(&harness, claim_for(holder('a'))).await).await;
    owned(leaving.claim(&harness, Claim { fingerprint: &"1".repeat(64), ..claim_for(holder('a')) }).await).await;
    owned(staying.claim(&harness, Claim { fingerprint: &"2".repeat(64), ..claim_for(holder('b')) }).await).await;
    assert_eq!(harness.store.key_owner_rows_of(leaving.account).await.unwrap(), 2);
    assert_eq!(leaving.browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(harness.store.key_owner_rows_of(leaving.account).await.unwrap(), 0);
    assert_eq!(harness.store.key_owner_rows_of(staying.account).await.unwrap(), 1);
    let mut successor = self::seat(&harness, "successor-after-delete").await;
    owned(successor.claim(&harness, claim_for(holder('c'))).await).await;
}

#[tokio::test]
async fn the_audit_keeps_only_the_first_eight_characters_of_the_fingerprint() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "prefix").await;
    let fingerprint = format!("9f8e7d6c{}", "0".repeat(56));
    owned(seat.claim(&harness, Claim { fingerprint: &fingerprint, ..claim_for(holder('a')) }).await).await;
    assert_eq!(seat.beat("/v1/key-owners/release", &fingerprint, &holder('a')).await.status(), 204);
    let (events, raw) = seat.audit_events().await;
    let changes: Vec<KeyOwnerChange> = events.iter().filter_map(|event| match event {
        AuditEvent::KeyOwner { key_fingerprint_prefix, change, .. } => {
            assert_eq!(key_fingerprint_prefix, "9f8e7d6c");
            Some(*change)
        }
        _ => None,
    }).collect();
    assert_eq!(changes, vec![KeyOwnerChange::Claimed, KeyOwnerChange::Released]);
    assert!(!raw.contains(&fingerprint));
    assert!(!raw.contains(&"0".repeat(20)));
    assert!(raw.contains("9f8e7d6c"));
}
