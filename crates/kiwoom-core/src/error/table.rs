use std::fmt;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use broker_core::health::UpstreamFault;

use crate::api_id::Endpoint;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeKey {
    Rest(u16),
    WsControl(u32),
    WsClose(u16),
}

impl fmt::Display for CodeKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CodeKey::Rest(c) => write!(f, "[{c}]"),
            CodeKey::WsControl(c) => write!(f, "WS {c}"),
            CodeKey::WsClose(c) => write!(f, "close {c}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Category {
    RateLimit,
    TokenInvalid,
    AuthBlocked,
    AuthIndeterminate,
    InvalidRequest,
    SymbolMismatch,
    BatchLimit,
    Unsupported,
    Transient,
    RealtimeCapacity,
    ControlRejected,
    SubscriptionMismatch,
    BusinessRejected,
    Unknown,
    Protocol,
    UpstreamDown,
}

impl Category {
    pub const fn fault(self) -> Option<UpstreamFault> {
        match self {
            Category::UpstreamDown => Some(UpstreamFault::Down),
            Category::Transient => Some(UpstreamFault::Flaky),
            Category::Protocol => Some(UpstreamFault::Schema),
            Category::TokenInvalid | Category::AuthBlocked | Category::AuthIndeterminate => Some(UpstreamFault::Auth),
            Category::RateLimit => Some(UpstreamFault::Limited),
            Category::InvalidRequest
            | Category::SymbolMismatch
            | Category::BatchLimit
            | Category::Unsupported
            | Category::RealtimeCapacity
            | Category::ControlRejected
            | Category::SubscriptionMismatch
            | Category::BusinessRejected
            | Category::Unknown => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Basis {
    Official,
    Observed,
    Reported,
    Standard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rule {
    Known(Category, Basis),
    Candidate { proposed: Category },
}

use Basis::*;
use Category::*;
use CodeKey::{Rest, WsClose, WsControl};
use Rule::{Candidate, Known};

pub const UNORDERABLE_SYMBOL_TEXT: &str = "이 종목은 선택한 시장에서 주문할 수 없습니다";

pub const CODE_TABLE: &[(CodeKey, Rule)] = &[
    (Rest(1501), Known(InvalidRequest, Official)),
    (Rest(1504), Known(InvalidRequest, Official)),
    (Rest(1505), Known(InvalidRequest, Official)),
    (Rest(1511), Known(InvalidRequest, Official)),
    (Rest(1512), Known(InvalidRequest, Official)),
    (Rest(1513), Known(InvalidRequest, Official)),
    (Rest(1514), Known(InvalidRequest, Official)),
    (Rest(1515), Known(InvalidRequest, Official)),
    (Rest(1516), Known(InvalidRequest, Official)),
    (Rest(1517), Known(InvalidRequest, Official)),
    (Rest(1518), Known(InvalidRequest, Official)),
    (Rest(1687), Known(InvalidRequest, Official)),
    (Rest(1700), Known(RateLimit, Official)),
    (Rest(1701), Known(RateLimit, Official)),
    (Rest(1702), Known(RateLimit, Official)),
    (Rest(1901), Known(SymbolMismatch, Official)),
    (Rest(1902), Known(SymbolMismatch, Official)),
    (Rest(1903), Known(SymbolMismatch, Official)),
    (Rest(1904), Known(BusinessRejected, Official)),
    (Rest(1999), Known(Transient, Official)),
    (Rest(8001), Known(AuthBlocked, Official)),
    (Rest(8002), Known(AuthBlocked, Official)),
    (Rest(8003), Known(AuthIndeterminate, Official)),
    (Rest(8005), Known(TokenInvalid, Official)),
    (Rest(8006), Known(AuthIndeterminate, Official)),
    (Rest(8009), Known(AuthIndeterminate, Official)),
    (Rest(8010), Known(AuthBlocked, Official)),
    (Rest(8011), Known(InvalidRequest, Official)),
    (Rest(8012), Known(InvalidRequest, Official)),
    (Rest(8015), Known(AuthIndeterminate, Official)),
    (Rest(8016), Known(InvalidRequest, Official)),
    (Rest(8020), Known(InvalidRequest, Official)),
    (Rest(8030), Known(AuthBlocked, Official)),
    (Rest(8031), Known(AuthBlocked, Official)),
    (Rest(8040), Known(AuthBlocked, Official)),
    (Rest(8050), Known(AuthBlocked, Official)),
    (Rest(8103), Known(AuthBlocked, Official)),
    (Rest(8104), Known(Unsupported, Official)),
    (Rest(8200), Known(Unsupported, Official)),
    (Rest(1631), Known(Transient, Observed)),
    (Rest(1634), Known(BatchLimit, Observed)),
    (Rest(2000), Known(BusinessRejected, Reported)),
    (WsControl(1), Known(ControlRejected, Official)),
    (WsControl(8005), Known(TokenInvalid, Official)),
    (WsControl(8031), Known(AuthBlocked, Official)),
    (WsControl(8050), Known(AuthBlocked, Official)),
    (WsControl(8103), Known(AuthBlocked, Official)),
    (WsControl(900004), Known(InvalidRequest, Official)),
    (WsControl(105112), Known(ControlRejected, Observed)),
    (WsControl(105115), Known(RealtimeCapacity, Observed)),
    (WsControl(105118), Known(RealtimeCapacity, Observed)),
    (WsControl(305003), Known(SubscriptionMismatch, Observed)),
    (WsControl(105110), Known(RateLimit, Reported)),
    (WsControl(100013), Known(ControlRejected, Reported)),
    (WsControl(8010), Candidate { proposed: AuthBlocked }),
    (WsControl(8030), Candidate { proposed: AuthBlocked }),
    (WsControl(8104), Candidate { proposed: Unsupported }),
    (WsControl(1702), Candidate { proposed: RateLimit }),
    (WsControl(1902), Candidate { proposed: SymbolMismatch }),
    (WsControl(1903), Candidate { proposed: SymbolMismatch }),
    (WsClose(1000), Known(Transient, Reported)),
    (WsClose(1006), Known(Transient, Reported)),
    (WsClose(1009), Known(Protocol, Reported)),
    (WsClose(1001), Known(Transient, Standard)),
    (WsClose(1002), Known(Protocol, Standard)),
    (WsClose(1003), Known(Protocol, Standard)),
    (WsClose(1007), Known(Protocol, Standard)),
    (WsClose(1010), Known(Protocol, Standard)),
    (WsClose(1008), Known(Unknown, Standard)),
    (WsClose(1011), Known(Transient, Standard)),
    (WsClose(1012), Known(Transient, Standard)),
    (WsClose(1013), Known(Transient, Standard)),
    (WsClose(1014), Known(Transient, Standard)),
    (WsClose(1005), Known(Transient, Standard)),
    (WsClose(1015), Known(Transient, Standard)),
];

pub fn rule(key: CodeKey) -> Option<Rule> {
    CODE_TABLE.iter().find(|(k, _)| *k == key).map(|(_, r)| *r)
}

pub fn classify(key: CodeKey) -> Category {
    match rule(key) {
        Some(Known(category, _)) => category,
        Some(Candidate { .. }) | None => Unknown,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Issue,
    Market,
}

impl Phase {
    pub fn of(api_id: Endpoint) -> Phase {
        if api_id == Endpoint::ISSUE { Phase::Issue } else { Phase::Market }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Retry {
    Never,
    AfterPause,
    Backoff,
    RefreshTokenOnce,
}

pub const CONFIRM_DELAY: Duration = Duration::from_millis(500);
pub const CONFIRM_WINDOW: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    Nothing,
    Gate,
    OutageOnRepeat,
    PathGate,
    LongPathGate,
    AuthGate,
    IssueInterval,
    PathOnRepeat,
    Path,
    Everything,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub retry: Retry,
    pub stop: Stop,
}

const fn p(retry: Retry, stop: Stop) -> Policy {
    Policy { retry, stop }
}

pub const fn policy(phase: Phase, category: Category) -> Policy {
    use Retry::*;
    use Stop::*;
    match (phase, category) {
        (_, AuthBlocked) => p(Never, Everything),
        (Phase::Market, RateLimit) => p(AfterPause, Gate),
        (Phase::Market, Transient) => p(Backoff, Gate),
        (Phase::Market, TokenInvalid) => p(RefreshTokenOnce, Nothing),
        (Phase::Market, AuthIndeterminate) => p(Never, AuthGate),
        (Phase::Market, InvalidRequest | SymbolMismatch | BatchLimit | BusinessRejected) => p(Never, Nothing),
        (Phase::Market, UpstreamDown) => p(Never, OutageOnRepeat),
        (Phase::Market, Unknown) => p(Never, PathGate),
        (Phase::Market, Protocol) => p(Never, LongPathGate),
        (Phase::Market, Unsupported) => p(Never, Path),
        (Phase::Market, RealtimeCapacity | ControlRejected | SubscriptionMismatch) => p(Never, Path),
        (Phase::Issue, RateLimit | Transient | UpstreamDown) => p(Never, IssueInterval),
        (Phase::Issue, TokenInvalid | AuthIndeterminate | Protocol) => p(Never, PathOnRepeat),
        (
            Phase::Issue,
            InvalidRequest | SymbolMismatch | BatchLimit | BusinessRejected | Unsupported | Unknown | RealtimeCapacity | ControlRejected | SubscriptionMismatch,
        ) => p(Never, Path),
    }
}

impl Stop {
    pub const fn closes_path_gate(self) -> bool {
        matches!(self, Stop::PathGate | Stop::LongPathGate)
    }

    pub const fn closes_shared_gate(self) -> bool {
        matches!(self, Stop::Gate | Stop::OutageOnRepeat)
    }

    pub const fn waits_for_second_answer(self) -> bool {
        matches!(self, Stop::OutageOnRepeat)
    }
}
