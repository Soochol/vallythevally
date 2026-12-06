use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Connect,
    AwaitResponse,
    ReadBody,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportError {
    pub stage: Stage,
    pub timed_out: bool,
}

pub const SEND_TIMEOUT: Duration = Duration::from_secs(15);

impl Stage {
    pub fn label(self) -> &'static str {
        match self {
            Stage::Connect => "연결",
            Stage::AwaitResponse => "응답 대기",
            Stage::ReadBody => "본문 수신",
        }
    }
}

impl TransportError {
    pub fn refused() -> Self {
        TransportError { stage: Stage::Connect, timed_out: false }
    }
}

impl std::fmt::Display for TransportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let stage = self.stage.label();
        if self.timed_out {
            write!(f, "{stage} 단계에서 {}초 시간 초과", SEND_TIMEOUT.as_secs())
        } else {
            write!(f, "{stage} 단계에서 실패")
        }
    }
}
