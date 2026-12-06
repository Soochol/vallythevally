use std::sync::{Arc, OnceLock};

use contract::audit::{OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{IdempotencyKey, OrderCommand, OrderNo, SignedOrder, SignedOrderResolution};
use contract::orders_user::{OrderAuditResultRequest, OrderIntentOpenList, OrderIntentReply, OrderIntentRequest, OrderIntentState};
use serde::Deserialize;

use super::device::DeviceKey;
use super::transport::{AuditRequest, AuditResponse, AuditTransport, Method};
use crate::clock::Clock;
use crate::config::Secret;

pub type OrderAuditSlot = Arc<OnceLock<Arc<OrderAuditClient>>>;

pub trait ConnectorTokens: Send + Sync {
    fn current(&self) -> Option<Secret<String>>;
}

pub struct AuditedIntent {
    client: Arc<OrderAuditClient>,
    key: IdempotencyKey,
}

impl AuditedIntent {
    pub fn client(&self) -> &Arc<OrderAuditClient> {
        &self.client
    }

    pub fn key(&self) -> &IdempotencyKey {
        &self.key
    }
}

pub struct SendPermit {
    audited: Option<AuditedIntent>,
}

impl SendPermit {
    pub(crate) fn local_only() -> SendPermit {
        SendPermit { audited: None }
    }

    fn audited(client: Arc<OrderAuditClient>, key: IdempotencyKey) -> SendPermit {
        SendPermit { audited: Some(AuditedIntent { client, key }) }
    }

    pub(crate) fn into_audited(self) -> Option<AuditedIntent> {
        self.audited
    }
}

pub enum IntentFence {
    Recorded(SendPermit),
    AlreadyRecorded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditFailure {
    NotSignedIn,
    Unreachable,
    UnknownPending,
    Refused(u16),
}

impl AuditFailure {
    pub fn is_retryable(self) -> bool {
        matches!(self, AuditFailure::Unreachable) || matches!(self, AuditFailure::Refused(status) if status >= 500 || status == 408 || status == 429)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExchangedSession {
    session_token: String,
    cookie_name: String,
}

#[derive(Clone)]
struct ApiSession {
    exchanged_from: String,
    cookie: String,
}

pub struct OrderAuditClient {
    transport: Arc<dyn AuditTransport>,
    key: DeviceKey,
    tokens: Arc<dyn ConnectorTokens>,
    clock: Clock,
    session: tokio::sync::Mutex<Option<ApiSession>>,
}

impl OrderAuditClient {
    pub fn new(transport: Arc<dyn AuditTransport>, key: DeviceKey, tokens: Arc<dyn ConnectorTokens>, clock: Clock) -> OrderAuditClient {
        OrderAuditClient { transport, key, tokens, clock, session: tokio::sync::Mutex::new(None) }
    }

    pub fn signed_in(&self) -> bool {
        self.tokens.current().is_some()
    }

    pub fn device_key(&self) -> &DeviceKey {
        &self.key
    }

    async fn session(&self) -> Result<ApiSession, AuditFailure> {
        let token = self.tokens.current().ok_or(AuditFailure::NotSignedIn)?;
        let mut cached = self.session.lock().await;
        if let Some(session) = cached.as_ref().filter(|session| session.exchanged_from == *token.expose()) {
            return Ok(session.clone());
        }
        *cached = None;
        let exchanged = self.transport.send(AuditRequest { method: Method::Post, path: "/v1/session/connector", cookie: None, bearer: Some(token.expose().clone()), body: None }).await.map_err(|_| AuditFailure::Unreachable)?;
        if exchanged.status != 200 {
            return Err(failure_of(&exchanged));
        }
        let ExchangedSession { session_token, cookie_name } = serde_json::from_str(&exchanged.body).map_err(|_| AuditFailure::Refused(exchanged.status))?;
        let cookie = format!("{cookie_name}={session_token}");
        let binding = serde_json::to_string(&self.key.binding(self.clock.now_ms())).expect("바인딩은 문자열과 정수뿐이다");
        let bound = self.transport.send(AuditRequest { method: Method::Post, path: "/v1/device-key", cookie: Some(cookie.clone()), bearer: None, body: Some(binding) }).await.map_err(|_| AuditFailure::Unreachable)?;
        if !(200..300).contains(&bound.status) {
            return Err(failure_of(&bound));
        }
        let session = ApiSession { exchanged_from: token.expose().clone(), cookie };
        *cached = Some(session.clone());
        Ok(session)
    }

    async fn forget_session(&self, cookie: &str) {
        let mut cached = self.session.lock().await;
        if cached.as_ref().is_some_and(|session| session.cookie == cookie) {
            *cached = None;
        }
    }

    async fn call(&self, method: Method, path: &'static str, body: Option<String>) -> Result<AuditResponse, AuditFailure> {
        for attempt in 0..2 {
            let session = self.session().await?;
            let response = self.transport.send(AuditRequest { method, path, cookie: Some(session.cookie.clone()), bearer: None, body: body.clone() }).await.map_err(|_| AuditFailure::Unreachable)?;
            if response.status == 401 && attempt == 0 {
                self.forget_session(&session.cookie).await;
                continue;
            }
            return Ok(response);
        }
        Err(AuditFailure::Refused(401))
    }

    pub fn sign_order(&self, command: OrderCommand, key: IdempotencyKey) -> SignedOrder {
        let signed_at_ms = self.clock.now_ms();
        let signature = self.key.sign(&command.signing_input(&key, signed_at_ms));
        SignedOrder { device_key: self.key.public_key(), signature, command, idempotency_key: key, signed_at_ms }
    }

    pub fn sign_resolution(&self, key: IdempotencyKey, order_no: Option<OrderNo>) -> SignedOrderResolution {
        let signed_at_ms = self.clock.now_ms();
        let signature = self.key.sign(&SignedOrderResolution::signing_input_of(&key, order_no.as_ref(), signed_at_ms));
        SignedOrderResolution { device_key: self.key.public_key(), idempotency_key: key, order_no, signed_at_ms, signature }
    }

    pub async fn record_intent(self: &Arc<Self>, command: OrderCommand, key: IdempotencyKey) -> Result<IntentFence, AuditFailure> {
        let order = self.sign_order(command, key.clone());
        let body = serde_json::to_string(&OrderIntentRequest { order, origin: OrderAuditOrigin::App }).expect("의도 요청은 직렬화된다");
        let response = self.call(Method::Post, "/v1/orders/intent", Some(body)).await?;
        if response.status != 200 {
            return Err(failure_of(&response));
        }
        let reply: OrderIntentReply = serde_json::from_str(&response.body).map_err(|_| AuditFailure::Refused(response.status))?;
        Ok(match reply.state {
            OrderIntentState::Recorded => IntentFence::Recorded(SendPermit::audited(Arc::clone(self), key)),
            OrderIntentState::Duplicate => IntentFence::AlreadyRecorded,
        })
    }

    pub async fn record_result(&self, key: IdempotencyKey, result: OrderAuditResult) -> Result<(), AuditFailure> {
        self.post_result(OrderAuditResultRequest { idempotency_key: key, result, resolution: None }).await
    }

    pub async fn resolve_by_user(&self, key: IdempotencyKey, order_no: Option<OrderNo>) -> Result<(), AuditFailure> {
        let resolution = self.sign_resolution(key.clone(), order_no.clone());
        let result = OrderAuditResult::Resolved { order_no, by: OrderResolvedBy::User };
        self.post_result(OrderAuditResultRequest { idempotency_key: key, result, resolution: Some(resolution) }).await
    }

    async fn post_result(&self, request: OrderAuditResultRequest) -> Result<(), AuditFailure> {
        let body = serde_json::to_string(&request).expect("결과 요청은 직렬화된다");
        let response = self.call(Method::Post, "/v1/orders/result", Some(body)).await?;
        if (200..300).contains(&response.status) { Ok(()) } else { Err(failure_of(&response)) }
    }

    pub async fn unresolved(&self) -> Result<OrderIntentOpenList, AuditFailure> {
        let response = self.call(Method::Get, "/v1/orders/unresolved", None).await?;
        if response.status != 200 {
            return Err(failure_of(&response));
        }
        serde_json::from_str(&response.body).map_err(|_| AuditFailure::Refused(response.status))
    }
}

#[derive(Deserialize)]
struct ErrorBody {
    code: String,
}

fn failure_of(response: &AuditResponse) -> AuditFailure {
    match (response.status, serde_json::from_str::<ErrorBody>(&response.body)) {
        (409, Ok(body)) if body.code == "unknown_pending" => AuditFailure::UnknownPending,
        (401, _) => AuditFailure::NotSignedIn,
        (status, _) => AuditFailure::Refused(status),
    }
}
