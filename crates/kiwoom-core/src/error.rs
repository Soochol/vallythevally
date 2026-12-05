use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use broker_core::health::UpstreamFault;

use crate::api_id::{ApiId, Endpoint};
use crate::transport::{SEND_TIMEOUT, TransportError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeKey {
    /// REST `return_msg`의 `[NNNN:…]`·`[NNNN]`.
    Rest(u16),
    /// WebSocket LOGIN·REG·REMOVE ACK의 `return_code`.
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
    /// 키움 포털 오류코드 목록·공식 명세·공식 SDK.
    Official,
    /// docs/kiwoom.md의 직접 관측.
    Observed,
    /// hoga-ops 기록이나 공개 구현의 관측 설명(docs/kiwoom-ws-errors.md).
    Reported,
    /// RFC 6455·IANA의 close 의미. 키움 관측은 없다.
    Standard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rule {
    Known(Category, Basis),
    /// docs/kiwoom-ws-errors.md §4: WS에서 온다는 근거가 약한 후보.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    Nothing,
    Gate,
    Outage,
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
        (Phase::Market, UpstreamDown) => p(Never, Outage),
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
        matches!(self, Stop::Gate | Stop::Outage)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Surface {
    Unavailable,
    AuthFailed,
    UnknownSymbol,
    Internal,
}

/// 실패를 설명하는 고정된 사유. 키움 메시지 원문은 비밀값을 되돌려 줄 수 있어 담지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Note {
    None,
    NotJson { kind: BodyKind, bytes: usize },
    Truncated,
    NotJsonObject,
    MissingReturnCode,
    MalformedReturnCode,
    MalformedReturnMessage,
    MultipleDetails(Vec<u16>),
    Schema { line: usize, column: usize },
    AnotherRequestsAnswer,
    BadTokenResponse,
    Transport(TransportError),
    QueueGone,
}

impl fmt::Display for Note {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Note::None => Ok(()),
            Note::NotJson { kind, bytes } => write!(f, "JSON이 아닌 {}입니다({bytes}바이트)", kind.label()),
            Note::Truncated => f.write_str("JSON 본문이 중간에 끊겼습니다"),
            Note::NotJsonObject => f.write_str("JSON 객체가 아닙니다"),
            Note::MissingReturnCode => f.write_str("return_code가 없습니다"),
            Note::MalformedReturnCode => f.write_str("return_code가 정수가 아닙니다"),
            Note::MalformedReturnMessage => f.write_str("return_msg가 문자열이 아닙니다"),
            Note::MultipleDetails(codes) => write!(f, "상세 코드가 여럿입니다: {codes:?}"),
            Note::Schema { line, column } => write!(f, "응답 본문이 예상한 모양이 아닙니다({line}행 {column}열)"),
            Note::AnotherRequestsAnswer => f.write_str("요청한 종목이 아닌 다른 종목의 응답입니다"),
            Note::BadTokenResponse => f.write_str("토큰이나 만료 시각을 읽지 못했습니다"),
            Note::Transport(e) => write!(f, "{e}"),
            Note::QueueGone => f.write_str("대기열이 멈췄습니다"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyKind {
    Html,
    Empty,
    Text,
}

impl BodyKind {
    fn label(self) -> &'static str {
        match self {
            BodyKind::Html => "HTML 문서",
            BodyKind::Empty => "빈 본문",
            BodyKind::Text => "글",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VendorReason(u32);

const KNOWN_VENDOR_REASONS: &[(u32, &str)] = &[
    (571489, "장이 열리지 않는 날입니다"),
    (571455, "매도할 잔고가 부족합니다(보유하지 않은 종목)"),
    (508975, "주문 가격이 가격 범위를 벗어났습니다"),
    (503721, "신용계좌 전용 조회입니다"),
    (501307, "거래소 구분이 올바르지 않습니다"),
];

impl VendorReason {
    pub fn number(self) -> u32 {
        self.0
    }

    pub fn known_text(self) -> Option<&'static str> {
        KNOWN_VENDOR_REASONS.iter().find(|(number, _)| *number == self.0).map(|(_, text)| *text)
    }
}

impl fmt::Display for VendorReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    category: Category,
    api_id: Endpoint,
    http_status: Option<u16>,
    return_code: Option<i64>,
    detail: Option<CodeKey>,
    vendor_reason: Option<VendorReason>,
    rate_allowance: Option<u32>,
    note: Note,
}

impl Failure {
    pub fn transport(api_id: impl Into<Endpoint>, e: TransportError) -> Failure {
        Failure { category: Transient, api_id: api_id.into(), http_status: None, return_code: None, detail: None, vendor_reason: None, rate_allowance: None, note: Note::Transport(e) }
    }

    pub fn queue_gone(api_id: impl Into<Endpoint>) -> Failure {
        Failure { category: Transient, api_id: api_id.into(), http_status: None, return_code: None, detail: None, vendor_reason: None, rate_allowance: None, note: Note::QueueGone }
    }

    pub fn protocol(api_id: impl Into<Endpoint>, note: Note) -> Failure {
        Failure { category: Protocol, api_id: api_id.into(), http_status: None, return_code: None, detail: None, vendor_reason: None, rate_allowance: None, note }
    }

    pub fn schema(api_id: impl Into<Endpoint>, envelope: Envelope, note: Note) -> Failure {
        Failure {
            category: Protocol,
            api_id: api_id.into(),
            http_status: Some(envelope.http_status),
            return_code: Some(envelope.return_code),
            detail: None,
            vendor_reason: None,
            rate_allowance: None,
            note,
        }
    }

    pub fn restored_auth_block(detail: CodeKey) -> Failure {
        Failure { category: AuthBlocked, api_id: Endpoint::ISSUE, http_status: None, return_code: None, detail: Some(detail), vendor_reason: None, rate_allowance: None, note: Note::None }
    }

    pub fn note(&self) -> &Note {
        &self.note
    }

    pub fn answered_with_envelope(&self) -> bool {
        self.category != UpstreamDown && self.return_code.is_some()
    }

    pub fn category(&self) -> Category {
        self.category
    }

    pub fn api_id(&self) -> Endpoint {
        self.api_id
    }

    pub fn http_status(&self) -> Option<u16> {
        self.http_status
    }

    pub fn return_code(&self) -> Option<i64> {
        self.return_code
    }

    pub fn neutral_text(&self) -> Option<&'static str> {
        (self.category() == BusinessRejected && self.detail == Some(Rest(1904))).then_some(UNORDERABLE_SYMBOL_TEXT)
    }

    pub fn detail(&self) -> Option<CodeKey> {
        self.detail
    }

    pub fn vendor_reason(&self) -> Option<VendorReason> {
        self.vendor_reason
    }

    pub fn rate_allowance(&self) -> Option<u32> {
        self.rate_allowance
    }

    pub fn policy(&self) -> Policy {
        policy(Phase::of(self.api_id), self.category)
    }

    pub fn surface(&self) -> Surface {
        let issue = self.api_id == Endpoint::ISSUE;
        match self.category {
            RateLimit | Transient | UpstreamDown => Surface::Unavailable,
            TokenInvalid | AuthBlocked | AuthIndeterminate => Surface::AuthFailed,
            _ if issue => Surface::AuthFailed,
            Unknown | BusinessRejected => Surface::Unavailable,
            SymbolMismatch if matches!(self.api_id.market(), Some(ApiId::Ka10095 | ApiId::Ka10099)) => Surface::Unavailable,
            SymbolMismatch => Surface::UnknownSymbol,
            InvalidRequest | BatchLimit | Unsupported | Protocol | RealtimeCapacity | ControlRejected | SubscriptionMismatch => Surface::Internal,
        }
    }

    fn evidence(&self) -> String {
        let mut parts = vec![self.api_id.as_str().to_owned()];
        if let Some(s) = self.http_status {
            parts.push(format!("HTTP {s}"));
        }
        if let Some(rc) = self.return_code {
            parts.push(format!("return_code {rc}"));
        }
        if let Some(d) = self.detail {
            match self.vendor_reason {
                Some(reason) => parts.push(format!("상세 {d}({reason})")),
                None => parts.push(format!("상세 {d}")),
            }
        }
        parts.join(", ")
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let ev = self.evidence();
        let note = match &self.note {
            Note::None => String::new(),
            n => format!(": {n}"),
        };
        match self.category {
            AuthBlocked if self.detail == Some(Rest(8050)) => f.write_str(
                "키움이 지정단말기 인증 실패([8050])로 거절했습니다. 키움 IP 미등록 또는 반복 발급 잠금입니다. \
                 지금 공인 IP를 키움 포털에 등록하세요. 반복 발급 잠금이면 포털에서 해제됐는지 확인하세요. \
                 조회와 토큰 발급을 모두 멈췄습니다. 고친 뒤 시스템 설정에서 다시 연결하세요. 서버를 다시 켤 필요는 없습니다",
            ),
            AuthBlocked => write!(f, "키움 인증에 실패했습니다({ev}). 조회와 토큰 발급을 모두 멈췄습니다. 앱키·시크릿을 확인하고 시스템 설정에서 새 키를 저장하세요"),
            TokenInvalid => write!(f, "키움이 토큰을 무효로 봅니다({ev})"),
            AuthIndeterminate => write!(f, "키움 인증이 원인을 알 수 없게 실패했습니다({ev}). 곧바로 다시 발급하지 않습니다"),
            RateLimit => write!(f, "키움 요청 개수 초과가 계속됩니다({ev})"),
            Transient => match &self.note {
                Note::Transport(t) if t.timed_out => write!(
                    f,
                    "키움 응답이 {}초 안에 오지 않았습니다({ev}, {} 단계)",
                    SEND_TIMEOUT.as_secs(),
                    t.stage.label()
                ),
                _ if self.http_status.is_none() => write!(f, "키움에 닿지 못했습니다({ev}){note}"),
                _ => write!(f, "키움이 일시적으로 응답하지 못했습니다({ev})"),
            },
            InvalidRequest | BatchLimit => write!(f, "키움이 요청을 거절했습니다({ev}){note}"),
            BusinessRejected if let Some(text) = self.neutral_text() => f.write_str(text),
            BusinessRejected => match self.vendor_reason.and_then(VendorReason::known_text) {
                Some(text) => write!(f, "키움이 이 조회를 거절했습니다({ev}){note}. {text}"),
                None => write!(f, "키움이 이 조회를 거절했습니다({ev}){note}"),
            },
            SymbolMismatch => write!(f, "키움에 종목이나 시장 정보가 없습니다({ev})"),
            Unsupported => write!(f, "키움이 이 계좌에서 지원하지 않는 API입니다({ev}). 이 조회를 멈췄습니다"),
            Unknown => write!(f, "키움이 알 수 없는 실패를 돌려줬습니다({ev}){note}"),
            Protocol => write!(f, "키움 응답 형식이 예상과 다릅니다({ev}){note}"),
            UpstreamDown => write!(f, "키움이 점검 중이거나 응답하지 못하는 것으로 보입니다({ev}){note}"),
            RealtimeCapacity | ControlRejected | SubscriptionMismatch => write!(f, "키움 실시간 제어가 거절됐습니다({ev}){note}"),
        }
    }
}

impl std::error::Error for Failure {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReturnCode {
    Missing,
    Number(i64),
    Malformed,
}

fn read_return_code(v: Option<&Value>) -> ReturnCode {
    match v {
        None | Some(Value::Null) => ReturnCode::Missing,
        Some(Value::Number(n)) => n.as_i64().map_or(ReturnCode::Malformed, ReturnCode::Number),
        Some(Value::String(s)) if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) => s.parse().map_or(ReturnCode::Malformed, ReturnCode::Number),
        Some(_) => ReturnCode::Malformed,
    }
}

/// `[` 바로 뒤 네 자리, 그 뒤 `:` 또는 `]`. `[17000]`은 상세 코드가 아니다.
pub fn rest_details(msg: &str) -> Vec<u16> {
    let bytes = msg.as_bytes();
    let mut found = Vec::new();
    for (i, _) in msg.match_indices('[') {
        let digits = &bytes[i + 1..bytes.len().min(i + 5)];
        let closed = matches!(bytes.get(i + 5), Some(b':' | b']'));
        if digits.len() == 4 && digits.iter().all(u8::is_ascii_digit) && closed {
            let code = std::str::from_utf8(digits).expect("ASCII 숫자").parse().expect("네 자리");
            if !found.contains(&code) {
                found.push(code);
            }
        }
    }
    found
}

pub fn vendor_reason(msg: &str, detail: u16) -> Option<VendorReason> {
    let bytes = msg.as_bytes();
    let head = format!("[{detail:04}](");
    msg.match_indices(&head).find_map(|(i, _)| {
        let start = i + head.len();
        let digits = bytes.get(start..start + 6)?;
        let closed = matches!(bytes.get(start + 6), Some(b':' | b')'));
        (closed && digits.iter().all(u8::is_ascii_digit)).then(|| VendorReason(std::str::from_utf8(digits).expect("ASCII 숫자").parse().expect("여섯 자리")))
    })
}

/// WebSocket `return_msg`의 상세 코드. REST와 같은 `[NNNN`에 더해 `CODE=NNNN`도 읽는다(docs/kiwoom-ws-errors.md §2).
pub fn ws_details(msg: &str) -> Vec<u16> {
    let mut found = rest_details(msg);
    for (i, _) in msg.match_indices("CODE=") {
        let rest = &msg.as_bytes()[i + 5..];
        let digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
        if digits == 4 {
            let code = std::str::from_utf8(&rest[..4]).expect("ASCII 숫자").parse().expect("네 자리");
            if !found.contains(&code) {
                found.push(code);
            }
        }
    }
    found
}

/// LOGIN·REG·REMOVE 응답 하나를 거절로 바꾼 것. `return_msg` 원문은 담지 않는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsRejection {
    pub category: Category,
    pub return_code: Option<i64>,
    pub detail: Option<u16>,
}

/// REST의 `judge`와 같은 순서: 상세 코드가 먼저, 그다음 `return_code`. 정수 0(또는 `"0"`)만 성공이다.
pub fn judge_ws_ack(reply: &serde_json::Map<String, Value>) -> Result<(), WsRejection> {
    let return_code = read_return_code(reply.get("return_code"));
    let number = match return_code {
        ReturnCode::Number(n) => Some(n),
        ReturnCode::Missing | ReturnCode::Malformed => None,
    };
    let reject = |category, detail| Err(WsRejection { category, return_code: number, detail });
    let msg = match reply.get("return_msg") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) => s,
        Some(_) => return reject(Protocol, None),
    };
    let details = ws_details(msg);
    let blocking = details.iter().copied().find(|&d| classify(WsControl(d.into())) == AuthBlocked);
    match (details.as_slice(), blocking, return_code) {
        (_, Some(d), _) => reject(AuthBlocked, Some(d)),
        (&[d], None, _) => reject(classify(WsControl(d.into())), Some(d)),
        ([_, _, ..], None, _) => reject(Protocol, None),
        ([], None, ReturnCode::Number(0)) => Ok(()),
        ([], None, ReturnCode::Number(n)) => reject(u32::try_from(n).map_or(Unknown, |c| classify(WsControl(c))), None),
        ([], None, ReturnCode::Missing | ReturnCode::Malformed) => reject(Protocol, None),
    }
}

fn in_phase(api_id: Endpoint, category: Category) -> Category {
    match (Phase::of(api_id), category) {
        (Phase::Issue, TokenInvalid) => AuthIndeterminate,
        (_, c) => c,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Envelope {
    pub http_status: u16,
    pub return_code: i64,
}

fn read_rate_allowance(msg: &str) -> Option<u32> {
    let after = msg.split_once("유량=")?.1;
    let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok().filter(|&n| n > 0)
}

enum Body {
    Object(serde_json::Map<String, Value>),
    NotObject,
    Truncated,
    NotJson(BodyKind),
}

impl Body {
    fn read(body: &str) -> Body {
        let trimmed = body.trim();
        if trimmed.is_empty() {
            return Body::NotJson(BodyKind::Empty);
        }
        match serde_json::from_str::<Value>(body) {
            Ok(Value::Object(m)) => Body::Object(m),
            Ok(_) => Body::NotObject,
            Err(_) if trimmed.starts_with('<') => Body::NotJson(BodyKind::Html),
            Err(e) if e.is_eof() => Body::Truncated,
            Err(_) => Body::NotJson(BodyKind::Text),
        }
    }
}

fn upstream_gateway_status(status: u16) -> bool {
    matches!(status, 502..=504)
}

fn judge_unreadable(api_id: Endpoint, status: u16, body: Body, bytes: usize) -> Failure {
    let note = match body {
        Body::NotJson(kind) => Note::NotJson { kind, bytes },
        Body::Truncated => Note::Truncated,
        Body::NotObject | Body::Object(_) => Note::NotJsonObject,
    };
    let category = match (status, &note) {
        (429, _) => RateLimit,
        (s, _) if upstream_gateway_status(s) => UpstreamDown,
        (_, Note::NotJson { .. }) => UpstreamDown,
        (_, Note::Truncated) => Transient,
        (500.., _) => Transient,
        (200, _) => Protocol,
        _ => Unknown,
    };
    Failure { category, api_id, http_status: Some(status), return_code: None, detail: None, vendor_reason: None, rate_allowance: None, note }
}

pub fn judge(api_id: impl Into<Endpoint>, status: u16, body: &str) -> Result<Envelope, Failure> {
    let api_id = api_id.into();
    let object = match Body::read(body) {
        Body::Object(m) => m,
        unreadable => return Err(judge_unreadable(api_id, status, unreadable, body.len())),
    };
    let return_code = read_return_code(object.get("return_code"));
    let msg = match object.get("return_msg") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) => s,
        Some(_) => {
            return Err(Failure {
                category: Protocol,
                api_id,
                http_status: Some(status),
                return_code: match return_code {
                    ReturnCode::Number(n) => Some(n),
                    _ => None,
                },
                detail: None,
                vendor_reason: None,
                rate_allowance: None,
                note: Note::MalformedReturnMessage,
            });
        }
    };
    let details = rest_details(msg);
    let blocking = details.iter().copied().find(|&d| classify(Rest(d)) == AuthBlocked);
    let (category, detail) = match (details.as_slice(), blocking) {
        (_, Some(d)) => (AuthBlocked, Some(d)),
        (&[d], None) => (in_phase(api_id, classify(Rest(d))), Some(d)),
        ([_, _, ..], None) => (Protocol, None),
        ([], None) => match (status, return_code) {
            (429, _) => (RateLimit, None),
            (s, _) if upstream_gateway_status(s) => (UpstreamDown, None),
            (500.., _) => (Transient, None),
            (200, ReturnCode::Number(0)) => return Ok(Envelope { http_status: 200, return_code: 0 }),
            (200, ReturnCode::Number(_)) => (Unknown, None),
            (200, ReturnCode::Missing | ReturnCode::Malformed) => (Protocol, None),
            _ => (Unknown, None),
        },
    };
    let note = match (return_code, details.len()) {
        (_, n) if n > 1 => Note::MultipleDetails(details.clone()),
        (ReturnCode::Missing, _) => Note::MissingReturnCode,
        (ReturnCode::Malformed, _) => Note::MalformedReturnCode,
        _ => Note::None,
    };
    Err(Failure {
        category,
        api_id,
        http_status: Some(status),
        return_code: match return_code {
            ReturnCode::Number(n) => Some(n),
            _ => None,
        },
        detail: detail.map(Rest),
        vendor_reason: detail.and_then(|d| vendor_reason(msg, d)),
        rate_allowance: if category == RateLimit { read_rate_allowance(msg) } else { None },
        note,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(name: &str) -> String {
        let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
    }

    fn category(api_id: ApiId, status: u16, body: &str) -> Option<Category> {
        judge(api_id, status, body).err().map(|f| f.category())
    }

    const EXPECTED_REST: &[(u16, Category)] = &[
        (1501, InvalidRequest),
        (1504, InvalidRequest),
        (1505, InvalidRequest),
        (1511, InvalidRequest),
        (1512, InvalidRequest),
        (1513, InvalidRequest),
        (1514, InvalidRequest),
        (1515, InvalidRequest),
        (1516, InvalidRequest),
        (1517, InvalidRequest),
        (1518, InvalidRequest),
        (1687, InvalidRequest),
        (1700, RateLimit),
        (1701, RateLimit),
        (1702, RateLimit),
        (1901, SymbolMismatch),
        (1902, SymbolMismatch),
        (1903, SymbolMismatch),
        (1904, BusinessRejected),
        (1999, Transient),
        (8001, AuthBlocked),
        (8002, AuthBlocked),
        (8003, AuthIndeterminate),
        (8005, TokenInvalid),
        (8006, AuthIndeterminate),
        (8009, AuthIndeterminate),
        (8010, AuthBlocked),
        (8011, InvalidRequest),
        (8012, InvalidRequest),
        (8015, AuthIndeterminate),
        (8016, InvalidRequest),
        (8020, InvalidRequest),
        (8030, AuthBlocked),
        (8031, AuthBlocked),
        (8040, AuthBlocked),
        (8050, AuthBlocked),
        (8103, AuthBlocked),
        (8104, Unsupported),
        (8200, Unsupported),
        (1631, Transient),
        (1634, BatchLimit),
        (2000, BusinessRejected),
    ];

    const EXPECTED_WS: &[(u32, Category)] = &[
        (1, ControlRejected),
        (8005, TokenInvalid),
        (8031, AuthBlocked),
        (8103, AuthBlocked),
        (100013, ControlRejected),
        (105110, RateLimit),
        (105112, ControlRejected),
        (105115, RealtimeCapacity),
        (105118, RealtimeCapacity),
        (305003, SubscriptionMismatch),
        (900004, InvalidRequest),
        (8010, Unknown),
        (8030, Unknown),
        (8104, Unknown),
        (1702, Unknown),
        (1902, Unknown),
        (1903, Unknown),
    ];

    #[test]
    fn every_listed_code_has_one_rule_and_the_expected_category() {
        for (i, (k, _)) in CODE_TABLE.iter().enumerate() {
            assert!(!CODE_TABLE[i + 1..].iter().any(|(o, _)| o == k), "{k:?}가 두 번 있습니다");
        }
        let rest_rows = CODE_TABLE.iter().filter(|(k, _)| matches!(k, Rest(_))).count();
        let official = CODE_TABLE.iter().filter(|(k, r)| matches!(k, Rest(_)) && matches!(r, Known(_, Official))).count();
        assert_eq!((rest_rows, official), (EXPECTED_REST.len(), 39), "공식 39개와 실측 1631·1634·2000");
        for &(code, want) in EXPECTED_REST {
            assert_eq!(classify(Rest(code)), want, "[{code}]");
        }
        let ws_rows = CODE_TABLE.iter().filter(|(k, _)| matches!(k, WsControl(_))).count();
        assert_eq!(ws_rows, EXPECTED_WS.len(), "WS 11개와 추정 후보 6개");
        for &(code, want) in EXPECTED_WS {
            assert_eq!(classify(WsControl(code)), want, "WS {code}");
        }
        let candidates = CODE_TABLE.iter().filter(|(_, r)| matches!(r, Candidate { .. })).count();
        assert_eq!(candidates, 6);
    }

    #[test]
    fn an_nxt_unorderable_symbol_is_a_business_rejection_that_stops_nothing_and_shows_a_neutral_text() {
        let body = r#"{"return_code": 20, "return_msg": "NXT 주문 불가 종목입니다. 종목코드=005930[1904:NXT 주문 불가 종목입니다. 종목코드=005930]"}"#;
        let failure = judge(crate::api_id::TradingApiId::Kt10000, 200, body).unwrap_err();
        assert_eq!((failure.category(), failure.detail()), (BusinessRejected, Some(Rest(1904))));
        assert_eq!(policy(Phase::of(failure.api_id()), failure.category()), Policy { retry: Retry::Never, stop: Stop::Nothing });
        assert_eq!(failure.to_string(), "이 종목은 선택한 시장에서 주문할 수 없습니다");
        assert!(!failure.to_string().contains("NXT") && !failure.to_string().contains("키움"));
        assert_eq!(failure.neutral_text(), Some(UNORDERABLE_SYMBOL_TEXT));
        let paging = judge(ApiId::Ka10081, 200, r#"{"return_code": 2, "return_msg": "next-key 값 형식이 올바르지 않습니다[1518:API ID=ka10081]"}"#).unwrap_err();
        assert_eq!((paging.category(), policy(Phase::Market, paging.category()).stop), (InvalidRequest, Stop::Nothing));
    }

    #[test]
    fn close_codes_and_unlisted_codes() {
        for (code, want) in [(1000, Transient), (1006, Transient), (1009, Protocol), (1008, Unknown), (1011, Transient), (1004, Unknown), (4000, Unknown)] {
            assert_eq!(classify(WsClose(code)), want, "close {code}");
        }
        for key in [Rest(8004), Rest(8100), Rest(9999), Rest(0), WsControl(u32::MAX), WsControl(105111)] {
            assert_eq!(classify(key), Unknown, "{key:?}: 8000대라는 이유로 인증 차단이 되지 않는다");
        }
    }

    #[test]
    fn the_same_detail_is_the_same_category_on_any_http_status() {
        for &(code, want) in EXPECTED_REST {
            let body = format!(r#"{{"return_code": 3, "return_msg": "실패[{code}:사유]"}}"#);
            for status in [200, 401, 403, 429, 500, 503] {
                assert_eq!(category(ApiId::Ka10081, status, &body), Some(want), "[{code}] HTTP {status}");
            }
        }
        let unknown = r#"{"return_code": 1, "return_msg": "실패[8100:처음 보는 코드]"}"#;
        for status in [200, 429, 500] {
            assert_eq!(category(ApiId::Ka10081, status, unknown), Some(Unknown), "모르는 상세는 429·5xx여도 재시도 권한을 얻지 않는다");
        }
    }

    #[test]
    fn observed_responses() {
        let observed = [
            ("ka10081_err_1511", 200, InvalidRequest, 1511),
            ("err_1700", 429, RateLimit, 1700),
            ("err_8005", 200, TokenInvalid, 8005),
            ("err_1634", 200, BatchLimit, 1634),
        ];
        for (name, status, want, code) in observed {
            let f = judge(ApiId::Ka10081, status, &fixture(name)).unwrap_err();
            assert_eq!((f.category(), f.detail(), f.http_status()), (want, Some(Rest(code)), Some(status)), "{name}");
        }
        for name in ["ka10081_005930", "ka10081_unknown_999999", "ka20006_unknown_999", "ka10099_0", "au10001_ok"] {
            assert_eq!(judge(ApiId::Ka10081, 200, &fixture(name)).map(|_| ()), Ok(()), "{name}");
        }
    }

    #[test]
    fn token_invalid_while_issuing_is_indeterminate() {
        let f = judge(ApiId::Au10001, 200, &fixture("err_8005")).unwrap_err();
        assert_eq!(f.category(), AuthIndeterminate, "발급의 8005를 다시 발급으로 고치지 않는다");
        assert_eq!(f.policy().retry, Retry::Never);
    }

    #[test]
    fn a_broken_or_missing_envelope_is_never_success() {
        for body in [
            "[]",
            "null",
            "{}",
            r#"{"list": []}"#,
            r#"{"return_code": null}"#,
            r#"{"return_code": "oops"}"#,
            r#"{"return_code": -0.5}"#,
            r#"{"return_code": 0.0}"#,
            r#"{"return_code": true}"#,
        ] {
            assert_eq!(category(ApiId::Ka10099, 200, body), Some(Protocol), "{body:?}");
        }
        assert_eq!(judge(ApiId::Ka10099, 200, r#"{"return_code": "0", "list": []}"#).map(|_| ()), Ok(()));
        assert_eq!(judge(ApiId::Ka10099, 200, r#"{"return_code": "0000", "list": []}"#).map(|_| ()), Ok(()));
        assert_eq!(category(ApiId::Ka10099, 200, r#"{"return_code": 0, "return_msg": "실패[8050:x]"}"#), Some(AuthBlocked), "상위 0이어도 실패 상세가 이긴다");
        assert_eq!(category(ApiId::Ka10099, 403, "[]"), Some(Unknown));
    }

    #[test]
    fn a_maintenance_page_an_empty_body_or_a_gateway_status_is_upstream_down() {
        let html = "<!DOCTYPE html><html><body>시스템 점검 중입니다</body></html>";
        for status in [200, 204, 403, 500, 502, 503, 504] {
            for body in [html, "  <html>proxy</html>\n", "", "  \n", "Service Unavailable"] {
                let f = judge(ApiId::Ka10081, status, body).unwrap_err();
                assert_eq!(f.category(), UpstreamDown, "HTTP {status} {body:?}");
                assert!(matches!(f.note(), Note::NotJson { bytes, .. } if *bytes == body.len()), "{:?}", f.note());
            }
        }
        for status in [502, 503, 504] {
            assert_eq!(category(ApiId::Ka10081, status, r#"{"return_code": 1, "return_msg": "점검"}"#), Some(UpstreamDown), "HTTP {status}");
            assert_eq!(category(ApiId::Ka10081, status, "[]"), Some(UpstreamDown), "HTTP {status}");
        }
        assert!(matches!(judge(ApiId::Ka10081, 200, html).unwrap_err().note(), Note::NotJson { kind: BodyKind::Html, .. }));
        assert!(matches!(judge(ApiId::Ka10081, 200, " ").unwrap_err().note(), Note::NotJson { kind: BodyKind::Empty, .. }));
        assert_eq!(category(ApiId::Ka10081, 429, html), Some(RateLimit), "429는 본문과 상관없이 한도 초과다");
        assert_eq!(category(ApiId::Ka10081, 503, r#"{"return_code": 5, "return_msg": "[8050:x]"}"#), Some(AuthBlocked), "상세 코드가 이긴다");
        assert_eq!(category(ApiId::Ka10081, 503, r#"{"return_code": 5, "return_msg": "[1700:x]"}"#), Some(RateLimit), "상세 코드가 이긴다");
    }

    #[test]
    fn a_truncated_json_body_is_transient_and_a_broken_envelope_object_is_protocol() {
        let f = judge(ApiId::Ka10081, 200, r#"{"return_code": 0, "list": [{"cur_prc"#).unwrap_err();
        assert_eq!((f.category(), f.note()), (Transient, &Note::Truncated));
        assert_eq!(f.policy(), Policy { retry: Retry::Backoff, stop: Stop::Gate });
        for body in ["{}", r#"{"return_code": "oops"}"#] {
            let f = judge(ApiId::Ka10081, 200, body).unwrap_err();
            assert_eq!((f.category(), f.policy().stop), (Protocol, Stop::LongPathGate), "{body}");
        }
    }

    #[test]
    fn upstream_down_closes_the_outage_gate_on_market_and_waits_the_issue_interval_on_issue() {
        assert_eq!(policy(Phase::Market, UpstreamDown), Policy { retry: Retry::Never, stop: Stop::Outage });
        assert_eq!(policy(Phase::Issue, UpstreamDown), Policy { retry: Retry::Never, stop: Stop::IssueInterval });
        assert_eq!(policy(Phase::Issue, Protocol).stop, Stop::PathOnRepeat);
        let f = judge(ApiId::Au10001, 200, "<html>점검</html>").unwrap_err();
        assert_eq!((f.category(), f.surface()), (UpstreamDown, Surface::Unavailable));
        let text = f.to_string();
        assert!(text.contains("점검") && text.contains("HTML 문서") && !text.contains("<html>"), "{text}");
    }

    #[test]
    fn the_failure_never_echoes_a_maintenance_page() {
        let secret = "FAKE-SECRET-err-4444";
        let f = judge(ApiId::Ka10081, 200, &format!("<html>{secret}</html>")).unwrap_err();
        assert!(!format!("{f} {f:?}").contains(secret), "{f:?}");
    }

    #[test]
    fn a_return_message_that_is_not_a_string_is_never_success() {
        for msg in [json!(["[8050:blocked]"]), json!({"detail": "[8050:blocked]"}), json!(42), json!(false)] {
            let body = json!({"return_code": 0, "return_msg": msg, "list": []}).to_string();
            assert_eq!(category(ApiId::Ka10099, 200, &body), Some(Protocol), "{msg}");
            assert_eq!(category(ApiId::Ka10099, 429, &body), Some(Protocol), "{msg}: 429여도 형식 오류가 이긴다");
        }
        for msg in [json!(null), json!("정상")] {
            let body = json!({"return_code": 0, "return_msg": msg, "list": []}).to_string();
            assert_eq!(judge(ApiId::Ka10099, 200, &body).map(|_| ()), Ok(()), "{msg}");
        }
        assert_eq!(judge(ApiId::Ka10099, 200, r#"{"return_code": 0, "list": []}"#).map(|_| ()), Ok(()), "메시지가 없어도 된다");
    }

    #[test]
    fn http_fallback_without_a_detail() {
        assert_eq!(category(ApiId::Ka10081, 429, "{}"), Some(RateLimit));
        assert_eq!(category(ApiId::Ka10081, 500, r#"{"return_code": 1, "return_msg": "오류"}"#), Some(Transient));
        assert_eq!(category(ApiId::Ka10081, 501, "[]"), Some(Transient));
        assert_eq!(category(ApiId::Ka10081, 403, "{}"), Some(Unknown), "401·403만으로 토큰을 다시 받지 않는다");
        assert_eq!(category(ApiId::Ka10081, 200, r#"{"return_code": 1, "return_msg": "알 수 없음"}"#), Some(Unknown));
    }

    #[test]
    fn detail_parser() {
        assert_eq!(rest_details("입력 값 오류입니다[1511:필수]"), [1511]);
        assert_eq!(rest_details("허용된 요청 개수를 초과하였습니다[1634]"), [1634]);
        assert_eq!(rest_details("a[x] b[8005:y]"), [8005]);
        assert!(rest_details("[17000]").is_empty());
        assert!(rest_details("[170]").is_empty());
        assert!(rest_details("[1700").is_empty());
        assert!(rest_details("[1700x]").is_empty());
        assert!(rest_details("정상적으로 처리되었습니다").is_empty());
        assert!(rest_details("[１７００]").is_empty());
        assert_eq!(rest_details("[8005:a] [8005:b]"), [8005]);
        assert_eq!(rest_details("[1700:a] [8005:b]"), [1700, 8005]);
    }

    #[test]
    fn conflicting_details_prefer_auth_blocked_then_fail_as_protocol() {
        assert_eq!(category(ApiId::Ka10081, 200, r#"{"return_code": 5, "return_msg": "[1700:a][8050:b]"}"#), Some(AuthBlocked));
        assert_eq!(category(ApiId::Ka10081, 200, r#"{"return_code": 5, "return_msg": "[1700:a][8005:b]"}"#), Some(Protocol));
    }

    fn business_rejection(msg: &str) -> Failure {
        let body = json!({"return_code": 20, "return_msg": msg}).to_string();
        judge(ApiId::Ka10081, 200, &body).unwrap_err()
    }

    #[test]
    fn a_business_rejection_keeps_the_inner_reason_number_and_stops_nothing() {
        let cases = [
            ("[2000](571455:합성 매도 사유)", Some(571455)),
            ("[2000](571489:합성 휴장 사유)", Some(571489)),
            ("[2000](599999:표에 없는 합성 사유)", Some(599999)),
            ("[2000](503721)", Some(503721)),
            ("[2000]", None),
            ("[2000:합성 사유]", None),
            ("[2000](57148:합성)", None),
            ("[2000](5714890:합성)", None),
            ("[2000] (571489:합성)", None),
            ("[2000](５７１４８９:합성)", None),
            ("[2000](57148a:합성)", None),
            ("[2000](571489", None),
        ];
        for (msg, want) in cases {
            let f = business_rejection(msg);
            assert_eq!((f.category(), f.detail(), f.vendor_reason().map(VendorReason::number)), (BusinessRejected, Some(Rest(2000)), want), "{msg}");
            assert_eq!((f.policy(), f.surface()), (p_never_nothing(), Surface::Unavailable), "{msg}");
        }
        let sell = business_rejection("[2000](571455:합성)");
        assert_eq!((sell.http_status(), sell.return_code()), (Some(200), Some(20)));
        assert!(sell.to_string().contains("상세 [2000](571455)"), "{sell}");
    }

    fn p_never_nothing() -> Policy {
        Policy { retry: Retry::Never, stop: Stop::Nothing }
    }

    #[test]
    fn a_business_rejection_while_issuing_stops_the_path() {
        let body = r#"{"return_code": 20, "return_msg": "[2000](571489:합성)"}"#;
        let f = judge(ApiId::Au10001, 200, body).unwrap_err();
        assert_eq!((f.category(), f.policy().stop, f.surface()), (BusinessRejected, Stop::Path, Surface::AuthFailed));
        assert_eq!(policy(Phase::Market, BusinessRejected), p_never_nothing());
    }

    #[test]
    fn a_business_rejection_says_what_we_know_and_never_echoes_the_message() {
        let secret = "FAKE-SECRET-err-3333";
        let f = business_rejection(&format!("[2000](571455:{secret})"));
        let text = f.to_string();
        assert!(!format!("{f} {f:?}").contains(secret), "{f:?}");
        assert!(text.contains("571455") && text.contains("매도할 잔고"), "{text}");
        for stop_words in ["다시 켤", "운영자", "멈"] {
            assert!(!text.contains(stop_words), "{stop_words}: {text}");
        }
        let unlisted = business_rejection(&format!("[2000](599999:{secret})")).to_string();
        assert!(unlisted.starts_with("키움이 이 조회를 거절했습니다(") && unlisted.contains("599999") && !unlisted.contains(secret), "{unlisted}");
        for (number, _) in KNOWN_VENDOR_REASONS {
            assert!(VendorReason(*number).known_text().is_some());
        }
    }

    #[test]
    fn retry_and_stop_by_category() {
        for phase in [Phase::Issue, Phase::Market] {
            for c in [AuthBlocked, Unknown, Protocol, AuthIndeterminate, InvalidRequest] {
                assert_eq!(policy(phase, c).retry, Retry::Never, "{phase:?} {c:?}");
            }
            assert_eq!(policy(phase, AuthBlocked).stop, Stop::Everything);
        }
        assert_eq!(policy(Phase::Market, Unknown).stop, Stop::PathGate);
        assert_eq!(policy(Phase::Market, Unsupported).stop, Stop::Path);
        assert_eq!(policy(Phase::Market, Protocol).stop, Stop::LongPathGate);
        assert_eq!(policy(Phase::Market, SymbolMismatch).stop, Stop::Nothing, "다른 종목은 계속 받는다");
        assert_eq!(policy(Phase::Market, RateLimit).stop, Stop::Gate);
        assert_eq!(policy(Phase::Market, Transient).stop, Stop::Gate);
        assert_eq!(policy(Phase::Market, AuthIndeterminate).stop, Stop::AuthGate);
        assert_eq!(policy(Phase::Issue, Unknown).stop, Stop::Path);
        assert_eq!(policy(Phase::Issue, AuthIndeterminate).stop, Stop::PathOnRepeat);
        assert_eq!(policy(Phase::Issue, Transient).stop, Stop::IssueInterval);
        assert_eq!(policy(Phase::Market, TokenInvalid).retry, Retry::RefreshTokenOnce);
        assert_eq!(policy(Phase::Issue, Transient).retry, Retry::Never, "발급은 일반 재시도를 쓰지 않는다");
    }

    #[test]
    fn observed_1631_is_transient_on_market_and_issue_interval_on_issue() {
        let body = r#"{"return_code": 7, "return_msg": "일시 오류[1631]"}"#;
        let market = judge(ApiId::Ka10032, 200, body).unwrap_err();
        assert_eq!((market.category(), market.detail(), market.return_code()), (Transient, Some(Rest(1631)), Some(7)));
        assert_eq!(market.policy(), Policy { retry: Retry::Backoff, stop: Stop::Gate });
        let issue = judge(ApiId::Au10001, 200, body).unwrap_err();
        assert_eq!(issue.category(), Transient);
        assert_eq!(issue.policy(), Policy { retry: Retry::Never, stop: Stop::IssueInterval });
    }

    #[test]
    fn market_failures_keep_no_message() {
        let secret = "FAKE-SECRET-err-2222";
        for body in [
            format!(r#"{{"return_code": 1, "return_msg": "실패[8999:{secret}]"}}"#),
            format!(r#"{{"return_code": 2, "return_msg": "입력 값 오류입니다[1511:{secret}]"}}"#),
            format!(r#"{{"return_code": 9, "return_msg": "{secret}"}}"#),
        ] {
            let f = judge(ApiId::Ka10081, 200, &body).unwrap_err();
            assert!(!format!("{f} {f:?}").contains(secret), "{f:?}");
        }
    }

    #[test]
    fn a_timeout_names_the_seconds_and_the_stage() {
        use crate::transport::{Stage, TransportError};
        let text = Failure::transport(ApiId::Ka10081, TransportError { stage: Stage::AwaitResponse, timed_out: true }).to_string();
        assert_eq!(text, "키움 응답이 15초 안에 오지 않았습니다(ka10081, 응답 대기 단계)");
        let refused = Failure::transport(ApiId::Ka10081, TransportError { stage: Stage::Connect, timed_out: false }).to_string();
        assert!(refused.contains("연결 단계") && !refused.contains("초 안에 오지 않았습니다"), "{refused}");
    }

    #[test]
    fn issue_failures_keep_no_message() {
        let body = r#"{"return_code": 3, "return_msg": "실패[8002:FAKE-APPKEY-err-1111]"}"#;
        let f = judge(ApiId::Au10001, 200, body).unwrap_err();
        assert!(!format!("{f} {f:?}").contains("FAKE-APPKEY"), "{f:?}");
    }
}
