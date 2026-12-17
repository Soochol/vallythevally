use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::UnixSeconds;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ApiErrorCode {
    BadRequest,
    NotFound,
    UnknownSymbol,
    /// 키움 조회 실패(네트워크, 5xx, 요청 개수 초과 반복).
    KiwoomUnavailable,
    /// 운영자가 고쳐야 한다.
    KiwoomAuthFailed,
    Conflict,
    PayloadTooLarge,
    /// 저장된 것보다 크지 않은 revision으로 저장하려 했다. 더 새 편집이 이미 저장돼 있다.
    StaleRevision,
    StaleClient,
    ScreenerNotReady,
    /// 있는 API 경로에 틀린 메서드를 보냈다.
    MethodNotAllowed,
    Forbidden,
    CollectorUnavailable,
    SignedOut,
    NotPrepared,
    RateLimited,
    Internal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ApiErrorReason {
    RateLimited,
    KiwoomUnreachable,
    KiwoomTimeout,
    KiwoomError,
    TokenInvalid,
    AuthBlocked,
    AuthIndeterminate,
    IssueInterval,
    TokenFile,
    SymbolMismatch,
    InvalidRequest,
    BusinessRejected,
    Unsupported,
    UnknownFailure,
    Protocol,
    UpstreamMaintenance,
    SymbolListLoading,
    MissingDay,
    Updating,
    DataChanged,
    RefetchStarted,
    RefetchInProgress,
    RefetchRequired,
    StaleData,
    NotConnected,
    OrdersOff,
    AccountChanged,
    UnsupportedBySource,
    MinuteUnavailable,
    WriterElsewhere,
    NotConfigured,
    AccountReadLimit,
}

impl ApiErrorReason {
    pub const fn upstream_text(self) -> Option<&'static str> {
        use ApiErrorReason::*;
        match self {
            RateLimited => Some("요청이 많아 잠시 기다립니다"),
            KiwoomUnreachable => Some("증권사 서버에 닿지 못했습니다"),
            KiwoomTimeout => Some("증권사 서버가 제때 답하지 않았습니다"),
            KiwoomError => Some("증권사 서버가 요청을 처리하지 못했습니다"),
            TokenInvalid => Some("접속 토큰이 더 이상 유효하지 않습니다"),
            AuthBlocked => Some("인증이 거절돼 조회와 토큰 발급을 멈췄습니다. 앱키·시크릿을 확인하고 시스템 설정에서 새 키를 저장하세요"),
            AuthIndeterminate => Some("인증 결과를 확인하지 못해 곧바로 다시 발급하지 않습니다"),
            IssueInterval => Some("토큰 발급 간격을 기다립니다"),
            TokenFile => Some("토큰 파일을 쓸 수 없어 토큰을 발급하지 않습니다. 파일을 고친 뒤 시스템 설정에서 토큰 파일을 다시 확인하세요"),
            SymbolMismatch => Some("종목이나 시장 정보가 없습니다"),
            InvalidRequest | BusinessRejected => Some("증권사가 이 요청을 거절했습니다"),
            Unsupported => Some("이 계좌에서 지원하지 않는 기능이라 이 조회를 멈췄습니다"),
            UnknownFailure => Some("증권사 서버가 알 수 없는 실패를 돌려줬습니다"),
            Protocol => Some("증권사 응답 형식이 예상과 다릅니다"),
            UpstreamMaintenance => Some("증권사 서버가 지금 응답하지 않습니다"),
            NotConnected => Some("증권사에 연결하지 않았습니다. 시스템 설정에서 연결하세요"),
            SymbolListLoading | MissingDay | Updating | DataChanged | RefetchStarted | RefetchInProgress | RefetchRequired | StaleData | OrdersOff | AccountChanged | UnsupportedBySource
            | MinuteUnavailable | WriterElsewhere | NotConfigured | AccountReadLimit => None,
        }
    }

    pub fn kiwoom_unusable(self, closure: LinkClosure) -> bool {
        self == ApiErrorReason::NotConnected || closure == LinkClosure::Interrupted
    }

    pub fn upstream_message(self, known: Option<&str>, retry_at: Option<domain::KstTime>) -> Option<String> {
        let text = self.upstream_text()?;
        let known = known.map(|known| format!(". {known}")).unwrap_or_default();
        Some(match retry_at {
            Some(at) => format!("{text}{known}. {at}에 다시 시도합니다"),
            None => format!("{text}{known}"),
        })
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum LinkClosure {
    #[default]
    NotClosed,
    Interrupted,
}

impl LinkClosure {
    pub fn is_not_closed(&self) -> bool {
        *self == LinkClosure::NotClosed
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiErrorBody {
    pub code: ApiErrorCode,
    /// 사람이 읽는 한국어 문장.
    pub message: String,
    pub reason: Option<ApiErrorReason>,
    pub retry_at: Option<UnixSeconds>,
    pub manual_action_required: bool,
    #[serde(default, skip_serializing_if = "LinkClosure::is_not_closed")]
    pub link_closure: LinkClosure,
}

/// 오류 응답의 본문. HTTP 4xx/5xx와 함께 온다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ApiError {
    pub error: ApiErrorBody,
}
