use std::time::Duration;

use futures::future::BoxFuture;
use serde::Deserialize;
use serde_json::Value;

use super::prompt::{API_VERSION, FALLBACK_BETA};
use crate::config::Secret;

pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
}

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
    pub tokens: Tokens,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProviderFailure {
    Unreachable,
    Rejected(u16),
    Malformed,
}

impl ProviderFailure {
    pub fn reason(&self) -> String {
        match self {
            ProviderFailure::Unreachable => "LLM 서버에 닿지 못했습니다".into(),
            ProviderFailure::Rejected(429 | 529) => "LLM 서버가 붐빕니다. 잠시 뒤 다시 해 보세요".into(),
            ProviderFailure::Rejected(status) => format!("LLM 서버가 요청을 받지 않았습니다(HTTP {status})"),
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
    pub fn new(base_url: &str, key: Secret<String>, fallbacks: bool) -> Anthropic {
        let http = reqwest::Client::builder().timeout(REQUEST_TIMEOUT).build().unwrap_or_default();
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
            let response = request.send().await.map_err(|_| ProviderFailure::Unreachable)?;
            let status = response.status();
            if !status.is_success() {
                return Err(ProviderFailure::Rejected(status.as_u16()));
            }
            let message: Message = response.json().await.map_err(|_| ProviderFailure::Malformed)?;
            Ok(message.reply())
        })
    }
}

#[derive(Debug, Deserialize)]
pub struct Message {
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
        let tokens = Tokens { input: usage.input_tokens + usage.cache_creation_input_tokens.unwrap_or(0) + usage.cache_read_input_tokens.unwrap_or(0), output: usage.output_tokens };
        let answer = match self.stop_reason.as_deref() {
            Some("refusal") => Answer::Refused,
            Some("max_tokens") => Answer::Cut,
            _ => self.content.iter().filter(|b| b.kind == "text").filter_map(|b| b.text.as_deref()).find_map(|text| serde_json::from_str::<Produced>(text).ok()).map_or(Answer::Unreadable, |p| Answer::Code(p.source)),
        };
        Reply { answer, tokens }
    }
}
