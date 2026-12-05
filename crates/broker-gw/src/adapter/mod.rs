pub(crate) mod kis;
pub(crate) mod kiwoom;

use std::sync::Arc;

use contract::Broker;
use contract::broker_profile::BrokerProfile;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint, BrokerToken};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayReply, OrderCommand, OrderNo};
use contract::secret::SecretText;

use crate::account::Unreadable;
use crate::actor::{KeySlot, Route};
use crate::broker::{AccountPort, BrokerFailure, IssuedToken};
use crate::desk::{Call, error};
use crate::lease::LeaseTable;
use crate::limit::Priority;
use crate::order::ORDER_RATE_LIMIT_RESENDS;
use crate::live::{CallFailure, Page, Transports};
use crate::proof::KeyDigest;
use crate::watch::AccountSocket;

pub use kis::{KIS_APPROVAL_PATH, KIS_FILL_NOTICE_TR, KIS_TOKEN_PATH, kis_code, kis_refusal};
pub use kiwoom::{kiwoom_code, kiwoom_refusal};

#[derive(Debug)]
pub(crate) enum Session {
    Kiwoom { access_token: SecretText, expires_at: i64 },
    Kis { app_key: SecretText, app_secret: SecretText, access_token: SecretText, approval_key: Option<SecretText>, expires_at: i64, hts_id: Option<String> },
}

impl Session {
    pub(crate) fn access_token(&self) -> &SecretText {
        match self {
            Session::Kiwoom { access_token, .. } | Session::Kis { access_token, .. } => access_token,
        }
    }

    pub(crate) fn expires_at(&self) -> i64 {
        match self {
            Session::Kiwoom { expires_at, .. } | Session::Kis { expires_at, .. } => *expires_at,
        }
    }

    pub(crate) fn for_call(&self) -> CallSession {
        match self {
            Session::Kiwoom { access_token, .. } => CallSession::Kiwoom { access_token: access_token.clone() },
            Session::Kis { app_key, app_secret, access_token, hts_id, .. } => CallSession::Kis { app_key: app_key.clone(), app_secret: app_secret.clone(), access_token: access_token.clone(), hts_id: hts_id.clone() },
        }
    }
}

#[derive(Clone)]
pub(crate) enum CallSession {
    Kiwoom { access_token: SecretText },
    Kis { app_key: SecretText, app_secret: SecretText, access_token: SecretText, hts_id: Option<String> },
}

impl CallSession {
    pub(crate) const fn broker(&self) -> Broker {
        match self {
            CallSession::Kiwoom { .. } => Broker::Kiwoom,
            CallSession::Kis { .. } => Broker::Kis,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Query {
    Balance,
    Holdings,
    OpenOrders,
    BuyingPower { symbol: contract::SymbolCode, price: u32 },
    Fills,
    FillsRange { from: domain::KstDate, to: domain::KstDate },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pages {
    All,
    First,
}

pub(crate) enum Sent {
    Accepted(OrderNo),
    NotSent(GatewayError),
    Refused(GatewayError),
    Unknown,
}

pub(crate) fn refused(code: GatewayErrorCode) -> Sent {
    Sent::Refused(error(code))
}

pub(crate) struct BarRequest<'a> {
    pub code: domain::StockCode,
    pub venue: domain::Venue,
    pub period: domain::Period,
    pub today: domain::KstDate,
    pub cursor: Option<&'a str>,
}

pub(crate) fn venue_code(venue: contract::gateway::OrderVenue) -> &'static str {
    match venue {
        contract::gateway::OrderVenue::Krx => "KRX",
        contract::gateway::OrderVenue::Nxt => "NXT",
        contract::gateway::OrderVenue::Sor => "SOR",
    }
}

pub(crate) fn origin_of(origins: Vec<crate::account::OrderOrigin>, original: &OrderNo) -> Result<crate::account::OrderOrigin, Sent> {
    origins.into_iter().find(|origin| origin.order_no == *original).ok_or_else(|| refused(GatewayErrorCode::BusinessRejected))
}

pub(crate) fn ack_of<T: serde::de::DeserializeOwned>(page: &Page, read: impl Fn(&T) -> Result<OrderNo, Unreadable>) -> Sent {
    match serde_json::from_str::<T>(&page.body).map_err(|_| Unreadable("주문 응답 형식")).and_then(|ack| read(&ack)) {
        Ok(order_no) => Sent::Accepted(order_no),
        Err(reason) => {
            tracing::warn!(reason = reason.0, "주문 응답에서 주문번호를 읽지 못했다");
            Sent::Unknown
        }
    }
}

pub(crate) async fn write<L: LeaseTable, F, Fut>(call: &Call<'_, L>, route: &Route, window: &str, mut send: F) -> Result<Page, Sent>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Page, CallFailure>>,
{
    let guards_upstream = AnyAdapter::of(route.session.broker()).guards_upstream();
    let mut limited = 0u8;
    loop {
        call.admit(&route.fingerprint, window, Priority::Order).await.map_err(Sent::NotSent)?;
        match send().await {
            Ok(page) => {
                if guards_upstream {
                    call.upstream_up(None);
                }
                return Ok(page);
            }
            Err(CallFailure::UpstreamDown) => {
                call.upstream_down(None);
                return Err(Sent::Unknown);
            }
            Err(CallFailure::RateLimited { allowance }) if limited < ORDER_RATE_LIMIT_RESENDS => {
                limited += 1;
                tracing::warn!(limited, "주문이 한도 초과로 거절되어 창이 비면 다시 보낸다");
                call.held(&route.fingerprint, window, allowance);
            }
            Err(CallFailure::RateLimited { .. }) => return Err(refused(GatewayErrorCode::RateLimited)),
            Err(CallFailure::Refused(code)) => return Err(refused(code)),
            Err(CallFailure::Lost) => return Err(Sent::Unknown),
        }
    }
}

pub(crate) fn kst_unix(text: &str) -> Option<i64> {
    let digits: String = text.chars().filter(char::is_ascii_digit).collect();
    server::kiwoom::wire::parse_kst_datetime(&digits).map(domain::KstTime::unix)
}

pub(crate) trait BrokerAdapter {
    fn broker(&self) -> Broker;

    fn profile(&self) -> &'static BrokerProfile {
        self.broker().profile()
    }

    fn guards_upstream(&self) -> bool;

    fn supplies_bars(&self) -> bool;

    fn open(&self, key: BrokerKey, fingerprint: BrokerKeyFingerprint, digest: KeyDigest, token: BrokerToken) -> KeySlot;

    async fn issue_token(&self, io: &Transports, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure>;

    async fn route_check<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, sole: bool) -> Result<bool, GatewayError>;

    async fn read<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, query: Query) -> Result<Option<GatewayReply>, GatewayError>;

    async fn account_of<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, claimed: Option<BrokerAccountNo>) -> Result<Option<BrokerAccountNo>, GatewayError>;

    async fn watch<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError>;

    async fn execute<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent>;

    async fn bars<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, request: BarRequest<'_>) -> Result<GatewayReply, GatewayError>;
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum AnyAdapter {
    Kiwoom(kiwoom::KiwoomAdapter),
    Kis(kis::KisAdapter),
}

impl AnyAdapter {
    pub(crate) const fn of(broker: Broker) -> AnyAdapter {
        match broker {
            Broker::Kiwoom => AnyAdapter::Kiwoom(kiwoom::KiwoomAdapter),
            Broker::Kis => AnyAdapter::Kis(kis::KisAdapter),
        }
    }
}

impl BrokerAdapter for AnyAdapter {
    fn broker(&self) -> Broker {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.broker(),
            AnyAdapter::Kis(adapter) => adapter.broker(),
        }
    }

    fn guards_upstream(&self) -> bool {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.guards_upstream(),
            AnyAdapter::Kis(adapter) => adapter.guards_upstream(),
        }
    }

    fn supplies_bars(&self) -> bool {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.supplies_bars(),
            AnyAdapter::Kis(adapter) => adapter.supplies_bars(),
        }
    }

    fn open(&self, key: BrokerKey, fingerprint: BrokerKeyFingerprint, digest: KeyDigest, token: BrokerToken) -> KeySlot {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.open(key, fingerprint, digest, token),
            AnyAdapter::Kis(adapter) => adapter.open(key, fingerprint, digest, token),
        }
    }

    async fn issue_token(&self, io: &Transports, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.issue_token(io, key).await,
            AnyAdapter::Kis(adapter) => adapter.issue_token(io, key).await,
        }
    }

    async fn route_check<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, sole: bool) -> Result<bool, GatewayError> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.route_check(call, port, route, target, sole).await,
            AnyAdapter::Kis(adapter) => adapter.route_check(call, port, route, target, sole).await,
        }
    }

    async fn read<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, query: Query) -> Result<Option<GatewayReply>, GatewayError> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.read(call, port, route, target, query).await,
            AnyAdapter::Kis(adapter) => adapter.read(call, port, route, target, query).await,
        }
    }

    async fn account_of<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, claimed: Option<BrokerAccountNo>) -> Result<Option<BrokerAccountNo>, GatewayError> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.account_of(call, port, route, claimed).await,
            AnyAdapter::Kis(adapter) => adapter.account_of(call, port, route, claimed).await,
        }
    }

    async fn watch<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.watch(call, port, socket, target).await,
            AnyAdapter::Kis(adapter) => adapter.watch(call, port, socket, target).await,
        }
    }

    async fn execute<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.execute(call, port, route, command).await,
            AnyAdapter::Kis(adapter) => adapter.execute(call, port, route, command).await,
        }
    }

    async fn bars<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, request: BarRequest<'_>) -> Result<GatewayReply, GatewayError> {
        match self {
            AnyAdapter::Kiwoom(adapter) => adapter.bars(call, port, request).await,
            AnyAdapter::Kis(adapter) => adapter.bars(call, port, request).await,
        }
    }
}

