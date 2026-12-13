use super::MemoryStore;
use contract::audit::AuditEvent;

pub const GATEWAY_EVENT_TYPES: [&str; 3] = ["broker_connected", "broker_disconnected", "order_intent"];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GatewayDrain {
    pub events: u64,
    pub last_event_at_ms: Option<i64>,
    pub unresolved_intents: u64,
}

pub(super) fn event_type_name(event: &AuditEvent) -> Option<String> {
    serde_json::to_value(event).ok()?.get("type")?.as_str().map(str::to_owned)
}

pub(crate) fn is_gateway_event(event: &AuditEvent) -> bool {
    event_type_name(event).is_some_and(|name| GATEWAY_EVENT_TYPES.contains(&name.as_str()))
}

impl MemoryStore {
    pub fn gateway_drain(&self, since_ms: i64, unresolved_since_ms: i64) -> GatewayDrain {
        let (events, last_event_at_ms) = self.gateway_audit_since(since_ms);
        GatewayDrain { events, last_event_at_ms, unresolved_intents: self.open_gateway_intents_since(unresolved_since_ms) }
    }
}
