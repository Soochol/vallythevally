use std::fmt;

use serde_json::Value;

use crate::api_id::{ApiId, Endpoint};
use crate::transport::{SEND_TIMEOUT, TransportError};

use super::table::{Category, CodeKey, Phase, Policy, UNORDERABLE_SYMBOL_TEXT, classify, policy};
use Category::*;
use CodeKey::{Rest, WsControl};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Surface {
    Unavailable,
    AuthFailed,
    UnknownSymbol,
    Internal,
}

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
pub struct VendorReason(pub(super) u32);

pub(super) const KNOWN_VENDOR_REASONS: &[(u32, &str)] = &[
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

#[derive(Clone, PartialEq, Eq)]
struct BusinessText(String);

impl fmt::Debug for BusinessText {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<business>")
    }
}

fn strip_bracket_code(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    if bytes.len() >= 6 && bytes[0] == b'[' && bytes[1..5].iter().all(u8::is_ascii_digit) && bytes[5] == b']' {
        return Some(&text[6..]);
    }
    None
}

fn clean_business_message(msg: &str) -> Option<String> {
    let trimmed = msg.trim();
    let extracted = if let Some(after_code) = strip_bracket_code(trimmed) {
        let bytes = after_code.as_bytes();
        if bytes.len() >= 8 && bytes[0] == b'(' && bytes[1..7].iter().all(u8::is_ascii_digit) && bytes[7] == b':' {
            after_code[8..].strip_suffix(')').unwrap_or(&after_code[8..])
        } else if bytes.len() >= 8 && bytes[0] == b'(' && bytes[1..7].iter().all(u8::is_ascii_digit) && bytes[7] == b')' {
            &after_code[8..]
        } else {
            after_code
        }
    } else if trimmed.len() >= 7 && trimmed.as_bytes()[0] == b'[' && trimmed.as_bytes()[1..5].iter().all(u8::is_ascii_digit) && trimmed.as_bytes()[5] == b':' {
        trimmed[6..].strip_suffix(']').unwrap_or(&trimmed[6..])
    } else if let Some((head, _)) = trimmed.split_once('[')
        && !head.trim().is_empty()
    {
        head
    } else {
        trimmed
    };
    let text = extracted.trim();
    if text.is_empty() {
        return None;
    }
    let capped: String = text.chars().take(160).collect();
    let capped = capped.trim();
    (!capped.is_empty()).then(|| capped.to_owned())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    category: Category,
    api_id: Endpoint,
    http_status: Option<u16>,
    return_code: Option<i64>,
    detail: Option<CodeKey>,
    vendor_reason: Option<VendorReason>,
    business_msg: Option<BusinessText>,
    rate_allowance: Option<u32>,
    note: Note,
}

impl Failure {
    pub fn transport(api_id: impl Into<Endpoint>, e: TransportError) -> Failure {
        Failure { category: Transient, api_id: api_id.into(), http_status: None, return_code: None, detail: None, vendor_reason: None, business_msg: None, rate_allowance: None, note: Note::Transport(e) }
    }

    pub fn queue_gone(api_id: impl Into<Endpoint>) -> Failure {
        Failure { category: Transient, api_id: api_id.into(), http_status: None, return_code: None, detail: None, vendor_reason: None, business_msg: None, rate_allowance: None, note: Note::QueueGone }
    }

    pub fn protocol(api_id: impl Into<Endpoint>, note: Note) -> Failure {
        Failure { category: Protocol, api_id: api_id.into(), http_status: None, return_code: None, detail: None, vendor_reason: None, business_msg: None, rate_allowance: None, note }
    }

    pub fn schema(api_id: impl Into<Endpoint>, envelope: Envelope, note: Note) -> Failure {
        Failure {
            category: Protocol,
            api_id: api_id.into(),
            http_status: Some(envelope.http_status),
            return_code: Some(envelope.return_code),
            detail: None,
            vendor_reason: None,
            business_msg: None,
            rate_allowance: None,
            note,
        }
    }

    pub fn restored_auth_block(detail: CodeKey) -> Failure {
        Failure { category: AuthBlocked, api_id: Endpoint::ISSUE, http_status: None, return_code: None, detail: Some(detail), vendor_reason: None, business_msg: None, rate_allowance: None, note: Note::None }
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

    pub fn business_message(&self) -> Option<&str> {
        self.neutral_text()
            .or_else(|| self.vendor_reason.and_then(VendorReason::known_text))
            .or_else(|| self.business_msg.as_ref().map(|text| text.0.as_str()))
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsRejection {
    pub category: Category,
    pub return_code: Option<i64>,
    pub detail: Option<u16>,
}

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
    Failure { category, api_id, http_status: Some(status), return_code: None, detail: None, vendor_reason: None, business_msg: None, rate_allowance: None, note }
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
                business_msg: None,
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
        business_msg: if category == BusinessRejected { clean_business_message(msg).map(BusinessText) } else { None },
        rate_allowance: if category == RateLimit { read_rate_allowance(msg) } else { None },
        note,
    })
}
