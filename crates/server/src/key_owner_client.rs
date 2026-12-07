use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use contract::Broker as ContractBroker;
use contract::envelope::BrokerKeyFingerprint;
use contract::secret::SecretText;
use contract::key_owner::{KEY_OWNER_BEAT_EVERY_MS, KEY_OWNER_STALE_AFTER_MS, KeyOwnerBeat, KeyOwnerClaim, KeyOwnerClaimed, KeyOwnerConflict, KeyOwnerErrorCode, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace};
use direct_engine::Command;
use futures::future::BoxFuture;
use serde::Deserialize;
use tokio::sync::broadcast;
use tokio::task::JoinHandle;

use crate::api::Broker;
use crate::engine_host::EngineHandle;
use crate::kiwoom::api::Endpoint;
use crate::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use crate::order_audit::{ApiSessionClient, AuditFailure, Method};

const EVENT_BACKLOG: usize = 64;
const RELEASE_ALL_TIMEOUT: Duration = Duration::from_secs(2);
const TOKEN_REJECTED_BODY: &str = r#"{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}"#;

pub type KeyOwnerSlot = Arc<OnceLock<Arc<KeyOwnerClient>>>;
type OwnerKey = (ContractBroker, BrokerKeyFingerprint);

pub fn contract_broker(broker: Broker) -> ContractBroker {
    match broker {
        Broker::Kiwoom => ContractBroker::Kiwoom,
        Broker::Kis => ContractBroker::Kis,
    }
}

pub fn broker_key_fingerprint(broker: ContractBroker, app_key: &str) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::of(broker, &SecretText::new(app_key.to_owned()))
}

pub fn owner_fingerprint(fingerprint: BrokerKeyFingerprint) -> KeyOwnerFingerprint {
    KeyOwnerFingerprint::parse(&fingerprint.owner_hex()).expect("SHA-256 hex는 64자 소문자다")
}

pub fn random_holder() -> KeyOwnerHolder {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("OS 난수를 읽는다");
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    KeyOwnerHolder::parse(&hex).expect("16바이트 hex는 32자 소문자다")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOwnership {
    Owned,
    InUseElsewhere { place: Option<KeyOwnerPlace>, since_ms: Option<i64> },
    Superseded,
    ApiUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimResult {
    Owned { beat_every_ms: i64, stale_after_ms: i64 },
    InUseElsewhere { place: Option<KeyOwnerPlace>, since_ms: Option<i64> },
    ApiUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BeatResult {
    Owned,
    Superseded,
    ApiUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOwnerEvent {
    Lost { broker: ContractBroker, fingerprint: BrokerKeyFingerprint },
}

pub struct KeyOwnerClient {
    session: Arc<ApiSessionClient>,
    holder: KeyOwnerHolder,
    engine: Option<EngineHandle>,
    states: Mutex<HashMap<OwnerKey, KeyOwnership>>,
    beats: Mutex<HashMap<OwnerKey, JoinHandle<()>>>,
    armed_takeover: Mutex<HashSet<OwnerKey>>,
    events: broadcast::Sender<KeyOwnerEvent>,
}

impl KeyOwnerClient {
    pub fn new(session: Arc<ApiSessionClient>, engine: Option<EngineHandle>) -> Arc<KeyOwnerClient> {
        Self::with_holder(session, random_holder(), engine)
    }

    pub fn with_holder(session: Arc<ApiSessionClient>, holder: KeyOwnerHolder, engine: Option<EngineHandle>) -> Arc<KeyOwnerClient> {
        let (events, _) = broadcast::channel(EVENT_BACKLOG);
        Arc::new(KeyOwnerClient { session, holder, engine, states: Mutex::default(), beats: Mutex::default(), armed_takeover: Mutex::default(), events })
    }

    pub fn holder(&self) -> &KeyOwnerHolder {
        &self.holder
    }

    pub fn subscribe(&self) -> broadcast::Receiver<KeyOwnerEvent> {
        self.events.subscribe()
    }

    pub fn ownership(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) -> Option<KeyOwnership> {
        self.states.lock().expect("키 주인 상태 잠금").get(&(broker, fingerprint)).copied()
    }

    pub fn is_owner_for_order(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) -> bool {
        if !self.session.signed_in() {
            return true;
        }
        matches!(self.ownership(broker, fingerprint), Some(KeyOwnership::Owned | KeyOwnership::ApiUnavailable))
    }

    pub fn arm_takeover(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) {
        self.armed_takeover.lock().expect("키 가져오기 예약 잠금").insert((broker, fingerprint));
    }

    pub async fn claim(self: &Arc<Self>, broker: ContractBroker, fingerprint: BrokerKeyFingerprint, takeover: bool) -> ClaimResult {
        if !self.session.signed_in() {
            return ClaimResult::ApiUnavailable;
        }
        let key_fingerprint = owner_fingerprint(fingerprint);
        let signed_at_ms = self.session.clock().now_ms();
        let signing_input = KeyOwnerClaim::signing_input(broker, &key_fingerprint, KeyOwnerPlace::App, &self.holder, takeover, signed_at_ms);
        let signature = self.session.device_key().sign(&signing_input);
        let payload = KeyOwnerClaim { broker, key_fingerprint, place: KeyOwnerPlace::App, holder: self.holder.clone(), takeover, signed_at_ms, signature };
        let body = serde_json::to_string(&payload).expect("키 주인 claim 요청은 직렬화된다");
        match self.session.call(Method::Post, "/v1/key-owners/claim", Some(body)).await {
            Ok(response) if response.status == 200 => {
                let claimed = serde_json::from_str::<KeyOwnerClaimed>(&response.body).unwrap_or_else(|_| KeyOwnerClaimed::owned());
                self.states.lock().expect("키 주인 상태 잠금").insert((broker, fingerprint), KeyOwnership::Owned);
                self.start_beat(broker, fingerprint, claimed.beat_every_ms);
                ClaimResult::Owned { beat_every_ms: claimed.beat_every_ms, stale_after_ms: claimed.stale_after_ms }
            }
            Ok(response) if response.status == 409 => {
                let conflict = serde_json::from_str::<KeyOwnerConflict>(&response.body).ok();
                let (place, since_ms) = conflict.map_or((None, None), |c| (c.place, c.since_ms));
                self.stop_beat((broker, fingerprint));
                self.states.lock().expect("키 주인 상태 잠금").insert((broker, fingerprint), KeyOwnership::InUseElsewhere { place, since_ms });
                self.notify_lost(broker, fingerprint);
                ClaimResult::InUseElsewhere { place, since_ms }
            }
            Ok(response) => {
                tracing::warn!(status = response.status, "키 주인 claim 응답이 예상과 다릅니다. 2겹 보호로 계속합니다");
                self.mark_unavailable_unless_lost((broker, fingerprint));
                ClaimResult::ApiUnavailable
            }
            Err(AuditFailure::NotSignedIn) => ClaimResult::ApiUnavailable,
            Err(failure) => {
                tracing::warn!(?failure, "키 주인 서버에 닿지 못했습니다. 2겹 보호로 계속합니다");
                self.mark_unavailable_unless_lost((broker, fingerprint));
                ClaimResult::ApiUnavailable
            }
        }
    }

    pub async fn claim_before_issue(self: &Arc<Self>, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) -> ClaimResult {
        if !self.session.signed_in() {
            return ClaimResult::ApiUnavailable;
        }
        let key = (broker, fingerprint);
        if self.armed_takeover.lock().expect("키 가져오기 예약 잠금").remove(&key) {
            return self.claim(broker, fingerprint, true).await;
        }
        match self.ownership(broker, fingerprint) {
            Some(KeyOwnership::Owned) => ClaimResult::Owned { beat_every_ms: KEY_OWNER_BEAT_EVERY_MS, stale_after_ms: KEY_OWNER_STALE_AFTER_MS },
            Some(KeyOwnership::InUseElsewhere { place, since_ms }) => ClaimResult::InUseElsewhere { place, since_ms },
            Some(KeyOwnership::Superseded) => ClaimResult::InUseElsewhere { place: None, since_ms: None },
            None | Some(KeyOwnership::ApiUnavailable) => self.claim(broker, fingerprint, false).await,
        }
    }

    pub async fn takeover(self: &Arc<Self>, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) -> ClaimResult {
        self.armed_takeover.lock().expect("키 가져오기 예약 잠금").remove(&(broker, fingerprint));
        self.claim(broker, fingerprint, true).await
    }

    pub async fn beat_once(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) -> BeatResult {
        if !self.session.signed_in() {
            return BeatResult::ApiUnavailable;
        }
        let body = serde_json::to_string(&KeyOwnerBeat { broker, key_fingerprint: owner_fingerprint(fingerprint), holder: self.holder.clone() }).expect("키 주인 beat 요청은 직렬화된다");
        match self.session.call(Method::Post, "/v1/key-owners/beat", Some(body)).await {
            Ok(response) if (200..300).contains(&response.status) => {
                self.states.lock().expect("키 주인 상태 잠금").insert((broker, fingerprint), KeyOwnership::Owned);
                BeatResult::Owned
            }
            Ok(response) if response.status == 409 => {
                let conflict = serde_json::from_str::<KeyOwnerConflict>(&response.body).ok();
                if matches!(conflict.map(|c| c.code), None | Some(KeyOwnerErrorCode::TakenOver | KeyOwnerErrorCode::NotOwner | KeyOwnerErrorCode::KeyInUse)) {
                    self.states.lock().expect("키 주인 상태 잠금").insert((broker, fingerprint), KeyOwnership::Superseded);
                    self.notify_lost(broker, fingerprint);
                    return BeatResult::Superseded;
                }
                BeatResult::ApiUnavailable
            }
            Ok(response) => {
                tracing::warn!(status = response.status, "키 주인 beat 응답이 예상과 다릅니다");
                BeatResult::ApiUnavailable
            }
            Err(failure) => {
                tracing::warn!(?failure, "키 주인 beat를 보내지 못했습니다");
                BeatResult::ApiUnavailable
            }
        }
    }

    pub async fn release(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) {
        let key = (broker, fingerprint);
        self.stop_beat(key);
        self.armed_takeover.lock().expect("키 가져오기 예약 잠금").remove(&key);
        let was_owned = matches!(self.states.lock().expect("키 주인 상태 잠금").remove(&key), Some(KeyOwnership::Owned));
        if !was_owned || !self.session.signed_in() {
            return;
        }
        self.send_release(broker, fingerprint).await;
    }

    pub async fn release_all(&self) {
        let handles: Vec<JoinHandle<()>> = self.beats.lock().expect("키 주인 beat 잠금").drain().map(|(_, handle)| handle).collect();
        for handle in handles {
            handle.abort();
        }
        self.armed_takeover.lock().expect("키 가져오기 예약 잠금").clear();
        let owned: Vec<OwnerKey> = {
            let mut states = self.states.lock().expect("키 주인 상태 잠금");
            states.drain().filter_map(|(key, state)| (state == KeyOwnership::Owned).then_some(key)).collect()
        };
        if owned.is_empty() || !self.session.signed_in() {
            return;
        }
        let work = async {
            for (broker, fingerprint) in owned {
                self.send_release(broker, fingerprint).await;
            }
        };
        let _ = tokio::time::timeout(RELEASE_ALL_TIMEOUT, work).await;
    }

    async fn send_release(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) {
        let body = serde_json::to_string(&KeyOwnerBeat { broker, key_fingerprint: owner_fingerprint(fingerprint), holder: self.holder.clone() }).expect("키 주인 release 요청은 직렬화된다");
        if let Err(failure) = self.session.call(Method::Post, "/v1/key-owners/release", Some(body)).await {
            tracing::warn!(?failure, "키 주인 해제 요청을 보내지 못했습니다");
        }
    }

    fn mark_unavailable_unless_lost(&self, key: OwnerKey) {
        let mut states = self.states.lock().expect("키 주인 상태 잠금");
        if !matches!(states.get(&key), Some(KeyOwnership::InUseElsewhere { .. } | KeyOwnership::Superseded)) {
            states.insert(key, KeyOwnership::ApiUnavailable);
        }
    }

    fn notify_lost(&self, broker: ContractBroker, fingerprint: BrokerKeyFingerprint) {
        if let Some(engine) = &self.engine {
            engine.command(Command::KeyInUseElsewhere { id: fingerprint });
        }
        let _ = self.events.send(KeyOwnerEvent::Lost { broker, fingerprint });
    }

    fn stop_beat(&self, key: OwnerKey) {
        if let Some(handle) = self.beats.lock().expect("키 주인 beat 잠금").remove(&key) {
            handle.abort();
        }
    }

    fn start_beat(self: &Arc<Self>, broker: ContractBroker, fingerprint: BrokerKeyFingerprint, beat_every_ms: i64) {
        let key = (broker, fingerprint);
        self.stop_beat(key);
        let delay_secs = (beat_every_ms / 1000).max(1);
        let mut target = self.session.clock().now().plus_secs(delay_secs);
        let client = Arc::clone(self);
        let handle = tokio::spawn(async move {
            loop {
                client.session.clock().sleep_until(target).await;
                if client.ownership(broker, fingerprint) != Some(KeyOwnership::Owned) {
                    return;
                }
                if client.beat_once(broker, fingerprint).await == BeatResult::Superseded {
                    return;
                }
                target = target.plus_secs(delay_secs).max(client.session.clock().now().plus_secs(1));
            }
        });
        self.beats.lock().expect("키 주인 beat 잠금").insert(key, handle);
    }
}

#[derive(Deserialize)]
struct TokenRequestBody {
    appkey: String,
}

pub struct KeyOwnerTransport {
    inner: Arc<dyn Transport>,
    slot: KeyOwnerSlot,
}

impl KeyOwnerTransport {
    pub fn new(inner: Arc<dyn Transport>, slot: KeyOwnerSlot) -> KeyOwnerTransport {
        KeyOwnerTransport { inner, slot }
    }
}

impl Transport for KeyOwnerTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let inner = Arc::clone(&self.inner);
        let owner = if req.api_id == Endpoint::ISSUE { self.slot.get().cloned() } else { None };
        let fingerprint = owner
            .as_ref()
            .and_then(|_| serde_json::from_str::<TokenRequestBody>(req.body.expose()).ok())
            .map(|body| broker_key_fingerprint(ContractBroker::Kiwoom, &body.appkey));
        Box::pin(async move {
            if let (Some(owner), Some(fingerprint)) = (owner, fingerprint)
                && matches!(owner.claim_before_issue(ContractBroker::Kiwoom, fingerprint).await, ClaimResult::InUseElsewhere { .. })
            {
                return Ok(HttpResponse { status: 200, next_key: None, body: TOKEN_REJECTED_BODY.to_owned() });
            }
            inner.send(req).await
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use contract::Broker as ContractBroker;
    use contract::key_owner::{KEY_OWNER_BEAT_EVERY_MS, KeyOwnerClaim, KeyOwnerPlace};
    use domain::KstDate;
    use serde_json::{Value, json};

    use super::*;
    use crate::clock::{Clock, kst};
    use crate::config::Secret;
    use crate::kiwoom::rest::testing::{FakeTransport, ok};
    use crate::order_audit::{AuditRequest, AuditResponse, AuditTransport, BoxFuture as AuditBoxFuture, ConnectorTokens, DeviceKey, Unreached};

    #[derive(Clone, Copy)]
    enum Script {
        Allow,
        InUse,
        BeatSupersededAfter(usize),
        Unreachable,
    }

    struct FakeOwnerApi {
        requests: Mutex<Vec<AuditRequest>>,
        script: Mutex<Script>,
        beats_seen: Mutex<usize>,
        arrived: tokio::sync::Notify,
    }

    impl FakeOwnerApi {
        fn new(script: Script) -> Arc<FakeOwnerApi> {
            Arc::new(FakeOwnerApi { requests: Mutex::default(), script: Mutex::new(script), beats_seen: Mutex::new(0), arrived: tokio::sync::Notify::new() })
        }

        fn paths(&self) -> Vec<&'static str> {
            self.requests.lock().unwrap().iter().map(|r| r.path).collect()
        }

        fn bodies(&self, path: &str) -> Vec<Value> {
            self.requests.lock().unwrap().iter().filter(|r| r.path == path).map(|r| serde_json::from_str(r.body.as_deref().unwrap_or("null")).unwrap()).collect()
        }

        async fn wait_for(&self, path: &str, count: usize) {
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    let notified = self.arrived.notified();
                    if self.requests.lock().unwrap().iter().filter(|r| r.path == path).count() >= count {
                        return;
                    }
                    notified.await;
                }
            })
            .await
            .expect("기대한 키 주인 요청이 왔다");
        }
    }

    impl AuditTransport for FakeOwnerApi {
        fn send(&self, request: AuditRequest) -> AuditBoxFuture<Result<AuditResponse, Unreached>> {
            let script = *self.script.lock().unwrap();
            let reply = |status: u16, body: &str| Ok(AuditResponse { status, body: body.to_owned() });
            let answer = match (script, request.path) {
                (Script::Unreachable, _) => Err(Unreached),
                (_, "/v1/session/connector") => reply(200, r#"{"sessionToken":"sess-1","cookieName":"vally_session","deviceKeyBound":false}"#),
                (_, "/v1/device-key") => reply(204, ""),
                (Script::InUse, "/v1/key-owners/claim") => {
                    let body: Value = serde_json::from_str(request.body.as_deref().unwrap()).unwrap();
                    if body["takeover"] == json!(true) {
                        reply(200, &format!(r#"{{"state":"owned","beatEveryMs":{KEY_OWNER_BEAT_EVERY_MS},"staleAfterMs":90000}}"#))
                    } else {
                        reply(409, r#"{"code":"key_in_use","place":"web","sinceMs":1700000000000}"#)
                    }
                }
                (_, "/v1/key-owners/claim") => reply(200, &format!(r#"{{"state":"owned","beatEveryMs":{KEY_OWNER_BEAT_EVERY_MS},"staleAfterMs":90000}}"#)),
                (Script::BeatSupersededAfter(limit), "/v1/key-owners/beat") => {
                    let mut count = self.beats_seen.lock().unwrap();
                    *count += 1;
                    if *count > limit {
                        reply(409, r#"{"code":"taken_over"}"#)
                    } else {
                        reply(204, "")
                    }
                }
                (_, "/v1/key-owners/beat") => reply(204, ""),
                (_, "/v1/key-owners/release") => reply(204, ""),
                (_, other) => panic!("모르는 경로: {other}"),
            };
            self.requests.lock().unwrap().push(request);
            self.arrived.notify_waiters();
            Box::pin(async move { answer })
        }
    }

    struct FixedTokens(Option<String>);

    impl ConnectorTokens for FixedTokens {
        fn current(&self) -> Option<Secret<String>> {
            self.0.clone().map(Secret::new)
        }
    }

    fn token_request(app_key: &str) -> HttpRequest {
        HttpRequest {
            api_id: Endpoint::ISSUE,
            token: None,
            cont: None,
            body: Secret::new(json!({"grant_type": "client_credentials", "appkey": app_key, "secretkey": "secret-1"}).to_string()),
        }
    }

    #[tokio::test]
    async fn claim_beat_superseded_and_release_follow_fake_clock_and_signed_contract() {
        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let api = FakeOwnerApi::new(Script::BeatSupersededAfter(1));
        let (key, _) = DeviceKey::generate();
        let pub_key = key.public_key();
        let session = ApiSessionClient::new(api.clone(), key, Arc::new(FixedTokens(Some("tok-1".into()))), clock.clone());
        let client = KeyOwnerClient::new(session, None);
        let mut events = client.subscribe();
        let fp = broker_key_fingerprint(ContractBroker::Kiwoom, "APP-KEY-1");

        let claimed = client.claim(ContractBroker::Kiwoom, fp, false).await;
        assert_eq!(claimed, ClaimResult::Owned { beat_every_ms: KEY_OWNER_BEAT_EVERY_MS, stale_after_ms: KEY_OWNER_STALE_AFTER_MS });
        assert!(client.is_owner_for_order(ContractBroker::Kiwoom, fp));
        let claim_req: KeyOwnerClaim = serde_json::from_value(api.bodies("/v1/key-owners/claim")[0].clone()).unwrap();
        assert_eq!(claim_req.place, KeyOwnerPlace::App);
        assert!(!claim_req.takeover);
        let signing_input = KeyOwnerClaim::signing_input(claim_req.broker, &claim_req.key_fingerprint, claim_req.place, &claim_req.holder, claim_req.takeover, claim_req.signed_at_ms);
        assert!(pub_key.verify(signing_input.as_bytes(), &claim_req.signature));

        clock.jump(30);
        api.wait_for("/v1/key-owners/beat", 1).await;
        assert_eq!(client.ownership(ContractBroker::Kiwoom, fp), Some(KeyOwnership::Owned));

        clock.jump(30);
        api.wait_for("/v1/key-owners/beat", 2).await;
        let lost = tokio::time::timeout(Duration::from_secs(2), events.recv()).await.unwrap().unwrap();
        assert_eq!(lost, KeyOwnerEvent::Lost { broker: ContractBroker::Kiwoom, fingerprint: fp });
        assert_eq!(client.ownership(ContractBroker::Kiwoom, fp), Some(KeyOwnership::Superseded));
        assert!(!client.is_owner_for_order(ContractBroker::Kiwoom, fp));

        let fp2 = broker_key_fingerprint(ContractBroker::Kiwoom, "APP-KEY-2");
        *api.script.lock().unwrap() = Script::Allow;
        assert!(matches!(client.claim(ContractBroker::Kiwoom, fp2, false).await, ClaimResult::Owned { .. }));
        client.release(ContractBroker::Kiwoom, fp2).await;
        assert_eq!(api.bodies("/v1/key-owners/release").len(), 1);
        assert_eq!(client.ownership(ContractBroker::Kiwoom, fp2), None);
    }

    #[tokio::test]
    async fn the_synthetic_rejection_for_a_key_in_use_elsewhere_is_judged_as_a_rejected_token() {
        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let api = FakeOwnerApi::new(Script::InUse);
        let (key, _) = DeviceKey::generate();
        let session = ApiSessionClient::new(api.clone(), key, Arc::new(FixedTokens(Some("tok-1".into()))), clock.clone());
        let client = KeyOwnerClient::new(session, None);
        let slot: KeyOwnerSlot = Arc::default();
        assert!(slot.set(client).is_ok());
        let inner = Arc::new(FakeTransport::new(Duration::ZERO, |_| ok(json!({"token": "T1", "expires_dt": "20991231000000"}), None)));
        let transport = KeyOwnerTransport::new(Arc::new(inner.clone()), slot);

        let blocked = transport.send(token_request("APP-KEY-CONFLICT")).await.unwrap();
        let failure = crate::kiwoom::error::judge(Endpoint::ISSUE, blocked.status, &blocked.body).unwrap_err();
        let halt = crate::kiwoom::auth::Halt::Rejected(failure);
        assert!(halt.is_token_rejected() && halt.needs_acknowledgement(), "{halt:?}");
    }

    #[tokio::test]
    async fn superseded_and_in_use_keys_never_reissue_automatically_until_explicit_takeover() {
        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let api = FakeOwnerApi::new(Script::InUse);
        let (key, _) = DeviceKey::generate();
        let session = ApiSessionClient::new(api.clone(), key, Arc::new(FixedTokens(Some("tok-1".into()))), clock.clone());
        let client = KeyOwnerClient::new(session, None);
        let slot: KeyOwnerSlot = Arc::default();
        assert!(slot.set(client.clone()).is_ok());

        let inner = Arc::new(FakeTransport::new(Duration::ZERO, |_| ok(json!({"token": "T1", "expires_dt": "20991231000000"}), None)));
        let transport = KeyOwnerTransport::new(Arc::new(inner.clone()), slot);

        let blocked = transport.send(token_request("APP-KEY-CONFLICT")).await.unwrap();
        assert!(blocked.body.contains("8005"), "다른 주인이 살아 있으면 8005로 막아 발급을 멈춘다");
        assert_eq!(inner.sent().len(), 0, "claim 거절 시 키움 au10001을 호출하지 않는다");

        let blocked_again = transport.send(token_request("APP-KEY-CONFLICT")).await.unwrap();
        assert!(blocked_again.body.contains("8005"));
        assert_eq!(inner.sent().len(), 0, "자동 재발급하지 않는다");
        assert_eq!(api.bodies("/v1/key-owners/claim").len(), 1, "사용자 가져오기 전에는 다시 claim하지 않는다");

        let fp = broker_key_fingerprint(ContractBroker::Kiwoom, "APP-KEY-CONFLICT");
        client.arm_takeover(ContractBroker::Kiwoom, fp);
        let taken = transport.send(token_request("APP-KEY-CONFLICT")).await.unwrap();
        assert!(taken.body.contains("T1"));
        assert_eq!(inner.sent().len(), 1, "사용자 가져오기 뒤에만 au10001을 호출한다");
        assert_eq!(api.bodies("/v1/key-owners/claim")[1]["takeover"], json!(true));
    }

    #[tokio::test]
    async fn unreachable_api_falls_back_to_layer_two_without_blocking_token_issue() {
        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let api = FakeOwnerApi::new(Script::Unreachable);
        let (key, _) = DeviceKey::generate();
        let session = ApiSessionClient::new(api.clone(), key, Arc::new(FixedTokens(Some("tok-1".into()))), clock);
        let client = KeyOwnerClient::new(session, None);
        let slot: KeyOwnerSlot = Arc::default();
        assert!(slot.set(client).is_ok());

        let inner = Arc::new(FakeTransport::new(Duration::ZERO, |_| ok(json!({"token": "T-FALLBACK", "expires_dt": "20991231000000"}), None)));
        let transport = KeyOwnerTransport::new(Arc::new(inner.clone()), slot);

        let reply = transport.send(token_request("APP-KEY-OFFLINE")).await.unwrap();
        assert!(reply.body.contains("T-FALLBACK"));
        assert_eq!(inner.sent().len(), 1, "api가 닿지 않아도 시세·조회용 토큰 발급을 막지 않는다");
        assert!(api.paths().contains(&"/v1/session/connector"));
    }
}
