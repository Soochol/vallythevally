use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

use super::*;
use crate::api::KiwoomEnvironment;
use crate::bars::BarService;
use crate::clock::Clock;
use crate::config::{KiwoomCredentials, Secret};
use crate::instance::InstanceLock;
use crate::key_owner_client::{broker_key_fingerprint, owner_fingerprint};
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::error::{CodeKey, Failure};
use crate::kiwoom::key_file::{FileBases, KeyFile};
use crate::kiwoom::link::Link;
use crate::kiwoom::rest::KiwoomRest;
use crate::kiwoom::rest::testing::{FakeTransport, ok};
use crate::kiwoom::stream::KiwoomStream;
use crate::market_source::route::FeatureRoute;
use crate::market_source::{KiwoomHandle, MarketSource};
use crate::order_audit::{ApiSessionClient, AuditRequest, AuditResponse, AuditTransport, BoxFuture, ConnectorTokens, DeviceKey, Unreached};
use crate::screener::Screener;
use crate::screener::store::Store;
use crate::symbols::SymbolDirectory;
use crate::trading::KisAccountSettings;

struct RecordingApi {
    requests: Mutex<Vec<AuditRequest>>,
    arrived: tokio::sync::Notify,
}

impl RecordingApi {
    fn bodies(&self, path: &str) -> Vec<Value> {
        self.requests.lock().unwrap().iter().filter(|request| request.path == path).map(|request| serde_json::from_str(request.body.as_deref().unwrap_or("null")).unwrap()).collect()
    }

    async fn wait_for(&self, path: &str, count: usize) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let notified = self.arrived.notified();
                if self.bodies(path).len() >= count {
                    return;
                }
                notified.await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{path} 요청이 {count}번 오지 않았다: {:?}", self.requests.lock().unwrap().iter().map(|request| request.path).collect::<Vec<_>>()));
    }
}

impl AuditTransport for RecordingApi {
    fn send(&self, request: AuditRequest) -> BoxFuture<Result<AuditResponse, Unreached>> {
        let (status, body) = match request.path {
            "/v1/session/connector" => (200, r#"{"sessionToken":"sess-1","cookieName":"vally_session","deviceKeyBound":false}"#),
            "/v1/key-owners/claim" => (200, r#"{"state":"owned","beatEveryMs":30000,"staleAfterMs":90000}"#),
            _ => (204, ""),
        };
        self.requests.lock().unwrap().push(request);
        self.arrived.notify_waiters();
        Box::pin(async move { Ok(AuditResponse { status, body: body.to_owned() }) })
    }
}

struct SignedIn;

impl ConnectorTokens for SignedIn {
    fn current(&self) -> Option<Secret<String>> {
        Some(Secret::new("connector-token".to_owned()))
    }
}

fn credentials(key: &str) -> KiwoomCredentials {
    credentials_with_secret(key, "secret")
}

fn credentials_with_secret(key: &str, secret: &str) -> KiwoomCredentials {
    KiwoomCredentials { app_key: Secret::new(key.to_owned()), app_secret: Secret::new(secret.to_owned()) }
}

struct Rig {
    ring: Arc<KeyRing>,
    api: Arc<RecordingApi>,
    owner: Arc<KeyOwnerClient>,
    _dir: tempfile::TempDir,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let lock = InstanceLock::acquire(&dir.path().join("vally.lock")).unwrap();
    let clock = Clock::system();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| ok(serde_json::json!({"return_code": 0, "return_msg": "정상"}), None)));
    let rest = KiwoomRest::build(Arc::new(fake.clone()), KiwoomAuth::keyless(None), clock.clone(), Duration::ZERO, KiwoomEnvironment::Real);
    let symbols = Arc::new(SymbolDirectory::default());
    let route = Arc::new(FeatureRoute::new(rest.clone(), clock.clone()));
    let source: Arc<dyn MarketSource> = rest.clone().into();
    let bars = Arc::new(BarService::new(source, symbols.clone(), clock.clone()));
    let screener = Arc::new(Screener::new(Store::open(&dir.path().join("screener.duckdb")).unwrap(), KiwoomHandle::routed(route), bars, symbols.clone(), clock.clone()));
    let (stream, _desired) = KiwoomStream::detached();
    let link = Link::new(rest.clone(), symbols, screener, clock.clone(), false);
    let market_lane = Lane::market(rest, link, stream.account_feed());
    let bases = FileBases { token: dir.path().join("state").join("kiwoom-token.json"), registered_ip: dir.path().join("keys").join("kiwoom-ip.json"), held: lock.held() };
    let key_file = KeyFile::new(dir.path().join("keys").join("kiwoom-key.json"), &lock);
    let factory = LaneFactory { transport: Arc::new(fake), clock: clock.clone(), environment: KiwoomEnvironment::Real, spacing: Some(Duration::ZERO), ws_url: None, bases };
    let ring = Arc::new(KeyRing::new(KeySetup { store: key_file, keys: Vec::new(), factory }, market_lane));
    let api = Arc::new(RecordingApi { requests: Mutex::default(), arrived: tokio::sync::Notify::new() });
    let (device, _) = DeviceKey::generate();
    let session = ApiSessionClient::new(api.clone(), device, Arc::new(SignedIn), clock);
    let owner = KeyOwnerClient::new(session, None);
    ring.install_key_owner(owner.clone());
    Rig { ring, api, owner, _dir: dir }
}

fn fingerprint_text(app_key: &str) -> String {
    owner_fingerprint(broker_key_fingerprint(contract::Broker::Kiwoom, app_key)).as_str().to_owned()
}

fn claims_for(rig: &Rig, app_key: &str) -> Vec<Value> {
    let wanted = fingerprint_text(app_key);
    rig.api.bodies("/v1/key-owners/claim").into_iter().filter(|body| body["keyFingerprint"] == wanted.as_str()).collect()
}

#[tokio::test]
async fn a_key_added_or_enabled_while_signed_in_takes_its_owner_slot_without_waiting_for_a_token_issue() {
    let rig = rig();
    let id = rig.ring.add_for(Broker::Kiwoom, "첫 키", credentials("APPKEY-ADDED"), KisAccountSettings::default()).unwrap();
    rig.api.wait_for("/v1/key-owners/claim", 1).await;
    assert_eq!(claims_for(&rig, "APPKEY-ADDED").len(), 1);

    rig.ring.set_disabled(&id, true).unwrap();
    rig.api.wait_for("/v1/key-owners/release", 1).await;
    rig.ring.set_disabled(&id, false).unwrap();
    rig.api.wait_for("/v1/key-owners/claim", 2).await;
    assert_eq!(claims_for(&rig, "APPKEY-ADDED").len(), 2);
}

#[tokio::test]
async fn replacing_credentials_releases_the_old_app_key_and_claims_the_new_one() {
    let rig = rig();
    let id = rig.ring.add_for(Broker::Kiwoom, "키", credentials("APPKEY-OLD"), KisAccountSettings::default()).unwrap();
    rig.api.wait_for("/v1/key-owners/claim", 1).await;

    rig.ring.replace_credentials(&id, credentials("APPKEY-NEW")).unwrap();
    rig.api.wait_for("/v1/key-owners/release", 1).await;
    rig.api.wait_for("/v1/key-owners/claim", 2).await;
    let released = rig.api.bodies("/v1/key-owners/release");
    assert_eq!(released[0]["keyFingerprint"], fingerprint_text("APPKEY-OLD").as_str());
    assert_eq!(claims_for(&rig, "APPKEY-NEW").len(), 1);
}

#[tokio::test]
async fn replacing_only_the_secret_keeps_the_owner_lease_and_never_releases_or_reclaims_it() {
    let rig = rig();
    let id = rig.ring.add_for(Broker::Kiwoom, "키", credentials("APPKEY-SAME"), KisAccountSettings::default()).unwrap();
    rig.api.wait_for("/v1/key-owners/claim", 1).await;

    rig.ring.replace_credentials(&id, credentials_with_secret("APPKEY-SAME", "secret-2")).unwrap();
    rig.ring.replace_credentials(&id, credentials("APPKEY-OTHER")).unwrap();
    rig.api.wait_for("/v1/key-owners/release", 1).await;
    while claims_for(&rig, "APPKEY-OTHER").is_empty() {
        tokio::time::timeout(Duration::from_secs(5), rig.api.arrived.notified()).await.expect("새 앱키 claim이 오지 않았다");
    }
    assert_eq!(rig.api.bodies("/v1/key-owners/release").len(), 1, "앱키가 같은 교체는 해제하지 않는다");
    assert_eq!(claims_for(&rig, "APPKEY-SAME").len(), 1, "앱키가 같은 교체는 다시 claim하지 않는다");
}

#[tokio::test]
async fn an_acknowledged_connect_arms_the_takeover_before_the_token_issue_asks_for_the_owner_slot() {
    let rig = rig();
    let id = rig.ring.add_for(Broker::Kiwoom, "키", credentials("APPKEY-TAKEN"), KisAccountSettings::default()).unwrap();
    rig.api.wait_for("/v1/key-owners/claim", 1).await;
    let fingerprint = broker_key_fingerprint(contract::Broker::Kiwoom, "APPKEY-TAKEN");

    rig.ring.arm_takeover_for(Some(&id));
    rig.owner.claim_before_issue(contract::Broker::Kiwoom, fingerprint).await;
    let claims = claims_for(&rig, "APPKEY-TAKEN");
    assert_eq!(claims.last().unwrap()["takeover"], true, "{claims:?}");
}

#[tokio::test]
async fn an_8050_halt_acknowledged_while_it_spreads_is_not_put_back_on_its_own_key() {
    let rig = rig();
    rig.ring.add_for(Broker::Kiwoom, "키", credentials("APPKEY-8050"), KisAccountSettings::default()).unwrap();
    let lane = rig.ring.lock().entries[0].kiwoom_lane().unwrap().clone();
    let auth = lane.rest.auth();
    auth.restore_halt(Halt::Rejected(Failure::restored_auth_block(CodeKey::Rest(8050))));

    rig.ring.apply_ip_halt_reading(|entry| {
        let seen = entry.halt();
        auth.release_acknowledged();
        seen
    });

    assert!(rig.ring.ip_halt_since().is_some(), "해제 전에 읽은 8050은 IP 정지로 잡힌다");
    assert!(auth.halted().is_none(), "{:?}", auth.halted());
}

#[tokio::test]
async fn apply_ip_halt_does_not_rehalt_a_cleared_sibling_while_reconnect_is_in_flight() {
    let rig = rig();
    let k1 = rig.ring.add_for(Broker::Kiwoom, "첫째", credentials("APPKEY-1"), KisAccountSettings::default()).unwrap();
    let k2 = rig.ring.add_for(Broker::Kiwoom, "둘째", credentials("APPKEY-2"), KisAccountSettings::default()).unwrap();
    let lane1 = rig.ring.lock().entries.iter().find(|e| e.id == k1).unwrap().kiwoom_lane().unwrap().clone();
    let lane2 = rig.ring.lock().entries.iter().find(|e| e.id == k2).unwrap().kiwoom_lane().unwrap().clone();
    lane2.rest.auth().restore_halt(Halt::Rejected(Failure::restored_auth_block(CodeKey::Rest(8050))));
    rig.ring.reconcile();
    assert!(rig.ring.ip_halt_since().is_some());
    assert!(lane1.rest.auth().halted().is_some());

    let guard = rig.ring.begin_ip_halt_reconnect();
    lane1.rest.auth().release_acknowledged();
    assert!(!rig.ring.apply_ip_halt());
    assert!(lane1.rest.auth().halted().is_none(), "재연결 도중에는 푼 키를 다시 막지 않는다");

    lane2.rest.auth().release_acknowledged();
    drop(guard);
    rig.ring.reconcile();
    assert!(rig.ring.ip_halt_since().is_none());
    assert!(lane1.rest.auth().halted().is_none());
}
