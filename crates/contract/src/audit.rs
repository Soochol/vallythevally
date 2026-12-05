use std::fmt;

use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Broker;
use crate::accumulate::{AccumulateRuleId, AccumulateRunReply};
use crate::device::DeviceKeyFingerprint;
use crate::envelope::BrokerKeyFingerprint;
use crate::gateway::{GatewayErrorCode, IdempotencyKey, OrderCommand, OrderNo};
use crate::session::LoginProvider;
use crate::ticket::{AccountId, Audience};
use crate::wire::base64url_bytes;

pub const MAX_AUDIT_PAGE: usize = 500;
pub const TICKET_REFUSAL_AUDIT_WINDOW_MS: i64 = 10 * 60 * 1000;
const AUDIT_HASH_CONTEXT: &[u8] = b"tikk-audit-v1\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AuditHash([u8; 32]);

base64url_bytes!(AuditHash, 32, "auditHash");

impl AuditHash {
    pub const GENESIS: AuditHash = AuditHash([0; 32]);

    pub fn chain(prev: AuditHash, entry: &str) -> AuditHash {
        let mut context = Context::new(&SHA256);
        context.update(AUDIT_HASH_CONTEXT);
        context.update(&prev.0);
        context.update(entry.as_bytes());
        let mut out = [0u8; 32];
        out.copy_from_slice(context.finish().as_ref());
        AuditHash(out)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum VaultSyncAction {
    Enabled,
    Disabled,
    Uploaded,
    Downloaded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum OrderAuditResult {
    Accepted { order_no: OrderNo },
    Duplicate,
    Refused { code: GatewayErrorCode },
    Unknown,
    Resolved {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        order_no: Option<OrderNo>,
        by: OrderResolvedBy,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderResolvedBy {
    Probe,
    FillNotice,
    User,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatewayAuditRecord {
    pub account: AccountId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_key: Option<DeviceKeyFingerprint>,
    pub at_ms: i64,
    pub event: AuditEvent,
}

impl GatewayAuditRecord {
    pub fn from_gateway(&self) -> bool {
        matches!(self.event, AuditEvent::BrokerConnected { .. } | AuditEvent::BrokerDisconnected { .. } | AuditEvent::OrderSwitch { .. } | AuditEvent::OrderIntent { .. } | AuditEvent::OrderResult { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum AuditEvent {
    Login { provider: LoginProvider },
    Logout,
    DeviceKeyBound,
    BrokerConnected {
        broker: Broker,
        #[ts(type = "string")]
        key_fingerprint: BrokerKeyFingerprint,
    },
    BrokerDisconnected { broker: Broker },
    OrderSwitch { enabled: bool },
    OrderIntent { idempotency_key: IdempotencyKey, command: OrderCommand },
    OrderResult { idempotency_key: IdempotencyKey, result: OrderAuditResult },
    VaultSync { action: VaultSyncAction },
    TicketRefused { audience: Audience },
    AccumulateLease {
        #[ts(type = "number | null")]
        expires_at_ms: Option<i64>,
    },
    AccumulateRun { rule_id: AccumulateRuleId, run_date: String, reply: AccumulateRunReply },
    HeatmapCatalogPublished {
        #[ts(type = "number")]
        version: i64,
        themes: u16,
        symbols: u16,
        added: u16,
        removed: u16,
        changed: u16,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AuditEntry {
    #[ts(type = "number")]
    pub seq: i64,
    #[ts(type = "number")]
    pub at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string")]
    pub device_key: Option<DeviceKeyFingerprint>,
    pub event: AuditEvent,
}

impl AuditEntry {
    pub fn to_text(&self) -> String {
        serde_json::to_string(self).expect("감사 항목은 늘 JSON이 된다")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AuditRecord {
    #[ts(type = "number")]
    pub seq: i64,
    #[ts(type = "string")]
    pub prev_hash: AuditHash,
    #[ts(type = "string")]
    pub hash: AuditHash,
    pub entry: String,
}

impl AuditRecord {
    pub fn seal(prev: AuditHash, entry: &AuditEntry) -> AuditRecord {
        let text = entry.to_text();
        AuditRecord { seq: entry.seq, prev_hash: prev, hash: AuditHash::chain(prev, &text), entry: text }
    }

    pub fn entry(&self) -> Result<AuditEntry, serde_json::Error> {
        serde_json::from_str(&self.entry)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AuditPage {
    pub records: Vec<AuditRecord>,
    #[ts(type = "number")]
    pub cursor: i64,
    pub more: bool,
    #[ts(type = "number")]
    pub head_seq: i64,
    #[ts(type = "string")]
    pub head_hash: AuditHash,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainBreak {
    Sequence { index: usize },
    Link { index: usize },
    Hash { index: usize },
    Entry { index: usize },
}

impl fmt::Display for ChainBreak {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ChainBreak::Sequence { index } => write!(f, "{index}번째 기록의 순번이 이어지지 않는다"),
            ChainBreak::Link { index } => write!(f, "{index}번째 기록이 앞 기록의 해시를 가리키지 않는다"),
            ChainBreak::Hash { index } => write!(f, "{index}번째 기록의 해시가 맞지 않는다"),
            ChainBreak::Entry { index } => write!(f, "{index}번째 기록의 본문이 순번과 맞지 않는다"),
        }
    }
}

impl std::error::Error for ChainBreak {}

pub fn verify_chain(prev: AuditHash, after_seq: i64, records: &[AuditRecord]) -> Result<AuditHash, ChainBreak> {
    let mut head = prev;
    let mut seq = after_seq;
    for (index, record) in records.iter().enumerate() {
        if record.seq != seq + 1 {
            return Err(ChainBreak::Sequence { index });
        }
        if record.prev_hash != head {
            return Err(ChainBreak::Link { index });
        }
        if AuditHash::chain(head, &record.entry) != record.hash {
            return Err(ChainBreak::Hash { index });
        }
        if record.entry().ok().map(|entry| entry.seq) != Some(record.seq) {
            return Err(ChainBreak::Entry { index });
        }
        head = record.hash;
        seq = record.seq;
    }
    Ok(head)
}
