use std::fmt;

#[cfg(feature = "sign")]
use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Broker;
use crate::client_device::ClientDevice;
use crate::device::DeviceKeyFingerprint;
use crate::envelope::BrokerKeyFingerprint;
use crate::gateway::{GatewayErrorCode, IdempotencyKey, OrderCommand, OrderNo};
use crate::key_owner::{KeyOwnerChange, KeyOwnerPlace};
use crate::ops::{OpsAssistCalls, OpsAssistSettings, OpsFeedLimits, OpsMailLimit, OpsRealtimeLimits, OpsSignup, OpsSurface, VisitorAccess};
use crate::session::LoginProvider;
use crate::ticket::{AccountId, Audience};
use crate::wire::base64url_bytes;

pub const MAX_AUDIT_PAGE: usize = 500;
pub const TICKET_REFUSAL_AUDIT_WINDOW_MS: i64 = 10 * 60 * 1000;
#[cfg(feature = "sign")]
const AUDIT_HASH_CONTEXT: &[u8] = b"tikk-audit-v1\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AuditHash([u8; 32]);

base64url_bytes!(AuditHash, 32, "auditHash");

impl AuditHash {
    pub const GENESIS: AuditHash = AuditHash([0; 32]);

    #[cfg(feature = "sign")]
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderIntentKind {
    Place,
    Amend,
    Cancel,
}

impl OrderIntentKind {
    pub const fn of(command: &OrderCommand) -> Self {
        match command {
            OrderCommand::Place { .. } => OrderIntentKind::Place,
            OrderCommand::Amend { .. } => OrderIntentKind::Amend,
            OrderCommand::Cancel { .. } => OrderIntentKind::Cancel,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            OrderIntentKind::Place => "place",
            OrderIntentKind::Amend => "amend",
            OrderIntentKind::Cancel => "cancel",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "place" => Some(OrderIntentKind::Place),
            "amend" => Some(OrderIntentKind::Amend),
            "cancel" => Some(OrderIntentKind::Cancel),
            _ => None,
        }
    }

    pub const fn is_place(self) -> bool {
        matches!(self, OrderIntentKind::Place)
    }
}

impl OrderAuditResult {
    pub const fn settles(&self, kind: OrderIntentKind) -> bool {
        match self {
            OrderAuditResult::Duplicate => false,
            OrderAuditResult::Unknown => !kind.is_place(),
            OrderAuditResult::Accepted { .. } | OrderAuditResult::Refused { .. } | OrderAuditResult::Resolved { .. } => true,
        }
    }

    pub const fn order_no(&self) -> Option<&OrderNo> {
        match self {
            OrderAuditResult::Accepted { order_no } | OrderAuditResult::Resolved { order_no: Some(order_no), .. } => Some(order_no),
            _ => None,
        }
    }

    pub const fn carries_broker_order_no(&self) -> bool {
        matches!(self, OrderAuditResult::Accepted { .. } | OrderAuditResult::Resolved { order_no: Some(_), by: OrderResolvedBy::Probe | OrderResolvedBy::FillNotice })
    }

    pub const fn replaces(&self, settled: &OrderAuditResult) -> bool {
        matches!(settled, OrderAuditResult::Resolved { order_no: None, .. }) && self.carries_broker_order_no()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderAuditOrigin {
    #[default]
    Gateway,
    Web,
    App,
}

impl OrderAuditOrigin {
    pub const fn label(self) -> &'static str {
        match self {
            OrderAuditOrigin::Gateway => "gateway",
            OrderAuditOrigin::Web => "web",
            OrderAuditOrigin::App => "app",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "gateway" => Some(OrderAuditOrigin::Gateway),
            "web" => Some(OrderAuditOrigin::Web),
            "app" => Some(OrderAuditOrigin::App),
            _ => None,
        }
    }

    pub const fn is_user_seat(self) -> bool {
        matches!(self, OrderAuditOrigin::Web | OrderAuditOrigin::App)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderResolvedBy {
    Probe,
    FillNotice,
    User,
}

pub const UNRESOLVED_ORDER_WINDOW_MS: i64 = 24 * 3_600_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderUnresolved {
    pub idempotency_key: IdempotencyKey,
    pub command: OrderCommand,
    #[ts(type = "number")]
    pub at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderUnresolvedList {
    pub orders: Vec<OrderUnresolved>,
    #[serde(default)]
    pub claimed: Vec<OrderNo>,
}

pub fn claimed_order_nos<'a>(events: impl IntoIterator<Item = (i64, &'a AuditEvent)>, now_ms: i64) -> Vec<OrderNo> {
    let mut claimed: Vec<OrderNo> = Vec::new();
    for (at_ms, event) in events {
        if now_ms.saturating_sub(at_ms) > UNRESOLVED_ORDER_WINDOW_MS {
            continue;
        }
        let AuditEvent::OrderResult { result, .. } = event else { continue };
        let (OrderAuditResult::Accepted { order_no } | OrderAuditResult::Resolved { order_no: Some(order_no), .. }) = result else { continue };
        if !claimed.contains(order_no) {
            claimed.push(order_no.clone());
        }
    }
    claimed
}

pub fn unresolved_list<'a>(events: impl IntoIterator<Item = (i64, &'a AuditEvent)> + Clone, now_ms: i64) -> OrderUnresolvedList {
    OrderUnresolvedList { orders: unresolved_orders(events.clone(), now_ms), claimed: claimed_order_nos(events, now_ms) }
}

pub fn unresolved_orders<'a>(events: impl IntoIterator<Item = (i64, &'a AuditEvent)>, now_ms: i64) -> Vec<OrderUnresolved> {
    let mut open: Vec<OrderUnresolved> = Vec::new();
    for (at_ms, event) in events {
        match event {
            AuditEvent::OrderIntent { idempotency_key, command } if OrderIntentKind::of(command).is_place() => {
                if !open.iter().any(|order| order.idempotency_key == *idempotency_key) {
                    open.push(OrderUnresolved { idempotency_key: idempotency_key.clone(), command: command.clone(), at_ms });
                }
            }
            AuditEvent::OrderResult { idempotency_key, result } => {
                open.retain(|order| order.idempotency_key != *idempotency_key || !result.settles(OrderIntentKind::of(&order.command)));
            }
            _ => {}
        }
    }
    open.retain(|order| now_ms.saturating_sub(order.at_ms) <= UNRESOLVED_ORDER_WINDOW_MS);
    open
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum AuditTicketAudience {
    Rt,
    Gw,
}

impl From<Audience> for AuditTicketAudience {
    fn from(audience: Audience) -> Self {
        match audience {
            Audience::Rt => AuditTicketAudience::Rt,
        }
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
    UserOrderIntent { origin: OrderAuditOrigin, idempotency_key: IdempotencyKey, command: OrderCommand },
    OrderResult { idempotency_key: IdempotencyKey, result: OrderAuditResult },
    OrderDiagnostic { idempotency_key: IdempotencyKey, diagnostic: crate::order_diagnostic::OrderDiagnostic },
    VaultSync {
        action: VaultSyncAction,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        device: Option<ClientDevice>,
    },
    OtherSessionsRevoked,
    TicketRefused { audience: AuditTicketAudience },
    HeatmapCatalogPublished {
        #[ts(type = "number")]
        version: i64,
        themes: u16,
        symbols: u16,
        added: u16,
        removed: u16,
        changed: u16,
    },
    KeyOwner { broker: Broker, key_fingerprint_prefix: String, place: KeyOwnerPlace, change: KeyOwnerChange },
    OpsViewed { surface: OpsSurface },
    BroadcastSent { broadcast_id: String, kind: String, severity: String },
    BroadcastRetracted { broadcast_id: String },
    ChatErased { scope: String, messages: u32 },
    VisitorAccessChanged { from: VisitorAccess, to: VisitorAccess },
    SignupChanged { from: OpsSignup, to: OpsSignup },
    RealtimeLimitsChanged { from: OpsRealtimeLimits, to: OpsRealtimeLimits },
    AssistSettingsChanged { from: OpsAssistSettings, to: OpsAssistSettings },
    FeedLimitsChanged { from: OpsFeedLimits, to: OpsFeedLimits },
    AssistCallsChanged { from: OpsAssistCalls, to: OpsAssistCalls },
    MailLimitChanged { from: OpsMailLimit, to: OpsMailLimit },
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
    #[cfg(feature = "sign")]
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
    #[ts(type = "string")]
    pub account: AccountId,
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

#[cfg(feature = "sign")]
pub fn verify_chain(prev: AuditHash, after_seq: i64, records: &[AuditRecord]) -> Result<AuditHash, ChainBreak> {
    #[derive(Deserialize)]
    struct SealedSeq {
        seq: i64,
    }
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
        if serde_json::from_str::<SealedSeq>(&record.entry).ok().map(|sealed| sealed.seq) != Some(record.seq) {
            return Err(ChainBreak::Entry { index });
        }
        head = record.hash;
        seq = record.seq;
    }
    Ok(head)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gateway::{BrokerAccountNo, BrokerAccountRef, OrderPrice, OrderSide, OrderVenue};

    fn key(text: &str) -> IdempotencyKey {
        IdempotencyKey::parse(text).unwrap()
    }

    fn place() -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: crate::SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: crate::gateway::OrderFunding::Cash }
    }

    fn intent(text: &str) -> AuditEvent {
        AuditEvent::OrderIntent { idempotency_key: key(text), command: place() }
    }

    fn result(text: &str, result: OrderAuditResult) -> AuditEvent {
        AuditEvent::OrderResult { idempotency_key: key(text), result }
    }

    #[test]
    fn an_intent_without_a_settling_result_is_unresolved_and_unknown_does_not_settle() {
        let events = [
            (1_000, intent("order-key-000000001")),
            (1_001, result("order-key-000000001", OrderAuditResult::Accepted { order_no: OrderNo::parse("1").unwrap() })),
            (2_000, intent("order-key-000000002")),
            (2_001, result("order-key-000000002", OrderAuditResult::Unknown)),
            (3_000, intent("order-key-000000003")),
            (4_000, intent("order-key-000000004")),
            (4_001, result("order-key-000000004", OrderAuditResult::Refused { code: GatewayErrorCode::BusinessRejected })),
            (5_000, intent("order-key-000000005")),
            (5_001, result("order-key-000000005", OrderAuditResult::Unknown)),
            (5_002, result("order-key-000000005", OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::Probe })),
            (5_003, result("order-key-000000005", OrderAuditResult::Duplicate)),
        ];
        let open = unresolved_orders(events.iter().map(|(at, event)| (*at, event)), 10_000);
        let keys: Vec<_> = open.iter().map(|order| (order.idempotency_key.as_str().to_owned(), order.at_ms)).collect();
        assert_eq!(keys, vec![("order-key-000000002".to_owned(), 2_000), ("order-key-000000003".to_owned(), 3_000)]);
    }

    #[test]
    fn accepted_and_user_resolved_order_numbers_in_the_window_are_claimed() {
        let events = [
            (0, result("order-key-000000001", OrderAuditResult::Accepted { order_no: OrderNo::parse("1").unwrap() })),
            (1_000, result("order-key-000000002", OrderAuditResult::Accepted { order_no: OrderNo::parse("2").unwrap() })),
            (2_000, result("order-key-000000003", OrderAuditResult::Resolved { order_no: Some(OrderNo::parse("3").unwrap()), by: OrderResolvedBy::User })),
            (3_000, result("order-key-000000004", OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::Probe })),
            (4_000, result("order-key-000000005", OrderAuditResult::Accepted { order_no: OrderNo::parse("2").unwrap() })),
        ];
        let claimed = claimed_order_nos(events.iter().map(|(at, event)| (*at, event)), UNRESOLVED_ORDER_WINDOW_MS + 500);
        assert_eq!(claimed, vec![OrderNo::parse("2").unwrap(), OrderNo::parse("3").unwrap()]);
    }

    #[test]
    fn intents_older_than_the_window_are_not_revived() {
        let events = [(0, intent("order-key-000000001")), (UNRESOLVED_ORDER_WINDOW_MS, intent("order-key-000000002"))];
        let open = unresolved_orders(events.iter().map(|(at, event)| (*at, event)), UNRESOLVED_ORDER_WINDOW_MS + 1);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].idempotency_key.as_str(), "order-key-000000002");
    }

    #[test]
    fn unknown_settles_amend_and_cancel_but_not_place_and_duplicate_never_settles() {
        assert!(!OrderAuditResult::Unknown.settles(OrderIntentKind::Place));
        assert!(OrderAuditResult::Unknown.settles(OrderIntentKind::Amend));
        assert!(OrderAuditResult::Unknown.settles(OrderIntentKind::Cancel));
        for kind in [OrderIntentKind::Place, OrderIntentKind::Amend, OrderIntentKind::Cancel] {
            assert!(!OrderAuditResult::Duplicate.settles(kind));
            assert!(OrderAuditResult::Accepted { order_no: OrderNo::parse("1").unwrap() }.settles(kind));
            assert!(OrderAuditResult::Refused { code: GatewayErrorCode::BusinessRejected }.settles(kind));
            assert!(OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::User }.settles(kind));
        }
    }

    #[test]
    fn only_a_broker_backed_numbered_result_replaces_an_unnumbered_resolution() {
        let no = || OrderNo::parse("0000222").unwrap();
        let accepted = OrderAuditResult::Accepted { order_no: no() };
        let probed = OrderAuditResult::Resolved { order_no: Some(no()), by: OrderResolvedBy::Probe };
        let noticed = OrderAuditResult::Resolved { order_no: Some(no()), by: OrderResolvedBy::FillNotice };
        let user_numbered = OrderAuditResult::Resolved { order_no: Some(no()), by: OrderResolvedBy::User };
        let refused = OrderAuditResult::Refused { code: GatewayErrorCode::BusinessRejected };
        for unnumbered in [OrderResolvedBy::User, OrderResolvedBy::Probe, OrderResolvedBy::FillNotice].map(|by| OrderAuditResult::Resolved { order_no: None, by }) {
            assert!(accepted.replaces(&unnumbered));
            assert!(probed.replaces(&unnumbered));
            assert!(noticed.replaces(&unnumbered));
            assert!(!user_numbered.replaces(&unnumbered));
            assert!(!refused.replaces(&unnumbered));
            assert!(!OrderAuditResult::Unknown.replaces(&unnumbered));
            assert!(!unnumbered.replaces(&accepted));
        }
        assert!(!probed.replaces(&accepted));
        assert!(!accepted.replaces(&refused));
        assert!(!accepted.replaces(&user_numbered));
    }

    #[test]
    fn non_place_gateway_intents_never_enter_the_unresolved_list() {
        let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() };
        let symbol = crate::SymbolCode::parse("005930").unwrap();
        let cancel = OrderCommand::Cancel { target: target.clone(), symbol: symbol.clone(), original_order_no: OrderNo::parse("7").unwrap(), quantity: None };
        let amend = OrderCommand::Amend { target, symbol, original_order_no: OrderNo::parse("8").unwrap(), price: OrderPrice::Limit { price: 71_000 }, quantity: 1 };
        let events = [
            (1_000, AuditEvent::OrderIntent { idempotency_key: key("order-key-000000011"), command: cancel }),
            (2_000, AuditEvent::OrderIntent { idempotency_key: key("order-key-000000012"), command: amend }),
            (3_000, intent("order-key-000000013")),
        ];
        let open = unresolved_orders(events.iter().map(|(at, event)| (*at, event)), 5_000);
        let keys: Vec<_> = open.iter().map(|order| order.idempotency_key.as_str()).collect();
        assert_eq!(keys, vec!["order-key-000000013"]);
    }
}
