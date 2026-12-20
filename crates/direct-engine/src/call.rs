use std::fmt;

use contract::Broker;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::IdempotencyKey;
use contract::secret::SecretText;
use serde::{Deserialize, Serialize};

use crate::event::EngineEvent;

fn default_broker() -> Broker {
    Broker::Kiwoom
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum HttpMethod {
    Get,
    #[default]
    Post,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpHeader {
    pub name: String,
    pub value: SecretText,
}

impl HttpHeader {
    pub fn new(name: impl Into<String>, value: impl Into<String>) -> HttpHeader {
        HttpHeader { name: name.into(), value: SecretText::new(value.into()) }
    }
}

impl fmt::Debug for HttpHeader {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpHeader").field("name", &self.name).finish_non_exhaustive()
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpCall {
    pub id: u64,
    #[serde(default = "default_broker")]
    pub broker: Broker,
    #[serde(default)]
    pub method: HttpMethod,
    pub path: String,
    pub api_id: String,
    pub token: Option<SecretText>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub headers: Vec<HttpHeader>,
    pub body: SecretText,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continue_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order_key: Option<IdempotencyKey>,
}

impl HttpCall {
    pub fn kiwoom(id: u64, path: String, api_id: String, token: Option<SecretText>, body: SecretText, continue_key: Option<String>, order_key: Option<IdempotencyKey>) -> HttpCall {
        HttpCall { id, broker: Broker::Kiwoom, method: HttpMethod::Post, path, api_id, token, headers: Vec::new(), body, continue_key, order_key }
    }

    pub fn kis_get(id: u64, path: String, api_id: String, token: Option<SecretText>, headers: Vec<HttpHeader>) -> HttpCall {
        HttpCall { id, broker: Broker::Kis, method: HttpMethod::Get, path, api_id, token, headers, body: SecretText::new(String::new()), continue_key: None, order_key: None }
    }

    pub fn kis_post(id: u64, path: String, api_id: String, token: Option<SecretText>, headers: Vec<HttpHeader>, body: SecretText, order_key: Option<IdempotencyKey>) -> HttpCall {
        HttpCall { id, broker: Broker::Kis, method: HttpMethod::Post, path, api_id, token, headers, body, continue_key: None, order_key }
    }

    pub fn toss_get(id: u64, path: String, api_id: String, token: Option<SecretText>, headers: Vec<HttpHeader>) -> HttpCall {
        HttpCall { id, broker: Broker::Toss, method: HttpMethod::Get, path, api_id, token, headers, body: SecretText::new(String::new()), continue_key: None, order_key: None }
    }

    pub fn toss_post(id: u64, path: String, api_id: String, token: Option<SecretText>, headers: Vec<HttpHeader>, body: SecretText, order_key: Option<IdempotencyKey>) -> HttpCall {
        HttpCall { id, broker: Broker::Toss, method: HttpMethod::Post, path, api_id, token, headers, body, continue_key: None, order_key }
    }
}

impl fmt::Debug for HttpCall {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = self.path.split('?').next().unwrap_or(self.path.as_str());
        f.debug_struct("HttpCall").field("id", &self.id).field("broker", &self.broker).field("method", &self.method).field("path", &path).field("api_id", &self.api_id).finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailStage {
    Connect,
    AwaitResponse,
    ReadBody,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum HttpResult {
    Answered {
        status: u16,
        body: String,
        #[serde(default)]
        next_key: Option<String>,
        #[serde(default)]
        continues_without_key: bool,
    },
    Failed { stage: FailStage, timed_out: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Output {
    Http(HttpCall),
    WsOpen {
        key: BrokerKeyFingerprint,
        #[serde(default = "default_broker")]
        broker: Broker,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<SecretText>,
    },
    WsSend { key: BrokerKeyFingerprint, text: SecretText },
    WsClose { key: BrokerKeyFingerprint },
    Event(EngineEvent),
}
