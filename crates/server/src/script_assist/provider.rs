use std::time::Duration;

use futures::future::BoxFuture;
use serde::Deserialize;
use serde_json::Value;

use super::pricing::TokenUse;
use super::prompt::{API_VERSION, FALLBACK_BETA};
use crate::config::Secret;

pub const DEFAULT_ATTEMPT_TIMEOUT: Duration = Duration::from_secs(40);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    Code(String),
    Refused,
    Cut,
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub answer: Answer,
    pub tokens: TokenUse,
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProviderFailure {
    Unreachable,
    TimedOut,
    Rejected { status: u16, retry_after_secs: Option<u64> },
    Malformed,
}

impl ProviderFailure {
    pub fn upstream_status(&self) -> Option<u16> {
        match self {
            ProviderFailure::Rejected { status, .. } => Some(*status),
            _ => None,
        }
    }

    pub fn reason(&self) -> String {
        match self {
            ProviderFailure::Unreachable => "LLM 서버에 닿지 못했습니다".into(),
            ProviderFailure::TimedOut => "LLM 서버가 제때 답하지 않았습니다".into(),
            ProviderFailure::Rejected { status: 429 | 529, .. } => "LLM 서버가 붐빕니다. 잠시 뒤 다시 해 보세요".into(),
            ProviderFailure::Rejected { status, .. } => format!("LLM 서버가 요청을 받지 않았습니다(HTTP {status})"),
            ProviderFailure::Malformed => "LLM 서버의 답을 읽지 못했습니다".into(),
        }
    }
}

pub trait Provider: Send + Sync {
    fn ask<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>>;
}

pub struct Anthropic {
    http: reqwest::Client,
    endpoint: String,
    key: Secret<String>,
    fallbacks: bool,
}

impl Anthropic {
    pub fn new(base_url: &str, key: Secret<String>, fallbacks: bool, attempt_timeout: Duration) -> Anthropic {
        let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(5)).timeout(attempt_timeout).pool_max_idle_per_host(4).build().unwrap_or_default();
        Anthropic { http, endpoint: format!("{}/v1/messages", base_url.trim_end_matches('/')), key, fallbacks }
    }
}

impl Provider for Anthropic {
    fn ask<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            let mut request = self.http.post(&self.endpoint).header("x-api-key", self.key.expose()).header("anthropic-version", API_VERSION).json(body);
            if self.fallbacks {
                request = request.header("anthropic-beta", FALLBACK_BETA);
            }
            let response = request.send().await.map_err(|error| if error.is_timeout() { ProviderFailure::TimedOut } else { ProviderFailure::Unreachable })?;
            let status = response.status();
            if !status.is_success() {
                let retry_after_secs = response.headers().get("retry-after").and_then(|value| value.to_str().ok()).and_then(|value| value.trim().parse::<u64>().ok());
                return Err(ProviderFailure::Rejected { status: status.as_u16(), retry_after_secs });
            }
            let message: Message = response.json().await.map_err(|error| if error.is_timeout() { ProviderFailure::TimedOut } else { ProviderFailure::Malformed })?;
            Ok(message.reply())
        })
    }
}

#[derive(Debug, Deserialize)]
pub struct Message {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    content: Vec<Block>,
    stop_reason: Option<String>,
    usage: Usage,
}

#[derive(Debug, Deserialize)]
struct Block {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Usage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct Produced {
    source: String,
}

impl Message {
    pub fn reply(&self) -> Reply {
        let usage = &self.usage;
        let tokens = TokenUse { input: usage.input_tokens, cache_read: usage.cache_read_input_tokens.unwrap_or(0), cache_write: usage.cache_creation_input_tokens.unwrap_or(0), output: usage.output_tokens };
        let answer = match self.stop_reason.as_deref() {
            Some("refusal") => Answer::Refused,
            Some("max_tokens") => Answer::Cut,
            _ => self.content.iter().filter(|b| b.kind == "text").filter_map(|b| b.text.as_deref()).find_map(|text| serde_json::from_str::<Produced>(text).ok()).map_or(Answer::Unreadable, |p| Answer::Code(p.source)),
        };
        Reply { answer, tokens, model: self.model.clone() }
    }
}
