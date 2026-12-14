use std::fmt;

use domain::KstTime;

use browser_contract::{ApiErrorCode, ApiErrorReason, LinkClosure};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFailure {
    pub code: ApiErrorCode,
    pub reason: ApiErrorReason,
    pub message: String,
    pub retry_at: Option<KstTime>,
    pub manual_action_required: bool,
    pub link_closure: LinkClosure,
}

impl SourceFailure {
    pub fn new(code: ApiErrorCode, reason: ApiErrorReason, message: impl Into<String>) -> Self {
        SourceFailure { code, reason, message: message.into(), retry_at: None, manual_action_required: false, link_closure: LinkClosure::NotClosed }
    }

    pub fn retrying_at(self, retry_at: Option<KstTime>) -> Self {
        SourceFailure { retry_at, ..self }
    }

    pub fn requiring_manual_action(self) -> Self {
        self.requiring_manual_action_if(true)
    }

    pub fn requiring_manual_action_if(self, required: bool) -> Self {
        SourceFailure { manual_action_required: required, ..self }
    }

    pub fn closed_as(self, link_closure: LinkClosure) -> Self {
        SourceFailure { link_closure, ..self }
    }

    pub fn kiwoom_unusable(&self) -> bool {
        self.reason.kiwoom_unusable(self.link_closure)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceError {
    UnknownSymbol,
    Malformed(String),
    Failed(SourceFailure),
}

impl fmt::Display for SourceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SourceError::UnknownSymbol => f.write_str("없는 종목입니다"),
            SourceError::Malformed(message) => f.write_str(message),
            SourceError::Failed(failure) => f.write_str(&failure.message),
        }
    }
}

impl SourceError {
    pub fn kiwoom_unusable(&self) -> bool {
        matches!(self, SourceError::Failed(failure) if failure.kiwoom_unusable())
    }

    pub fn retry_at(&self) -> Option<KstTime> {
        match self {
            SourceError::Failed(failure) => failure.retry_at,
            SourceError::UnknownSymbol | SourceError::Malformed(_) => None,
        }
    }
}

impl std::error::Error for SourceError {}
