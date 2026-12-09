use super::{MemoryStore, PgStore};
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

fn event_type_list() -> String {
    GATEWAY_EVENT_TYPES.iter().map(|name| format!("'{name}'")).collect::<Vec<_>>().join(", ")
}

impl MemoryStore {
    pub fn gateway_drain(&self, since_ms: i64, unresolved_since_ms: i64) -> GatewayDrain {
        let (events, last_event_at_ms) = self.gateway_audit_since(since_ms);
        GatewayDrain { events, last_event_at_ms, unresolved_intents: self.open_gateway_intents_since(unresolved_since_ms) }
    }
}

impl PgStore {
    pub async fn gateway_drain(&self, since_ms: i64, unresolved_since_ms: i64) -> Result<GatewayDrain, sqlx::Error> {
        let mut snapshot = self.read_snapshot().await?;
        let events = format!(
            "SELECT COUNT(*), MAX((entry::jsonb ->> 'atMs')::bigint) FROM audit_log WHERE (entry::jsonb #>> '{{event,type}}') IN ({}) AND (entry::jsonb ->> 'atMs')::bigint >= $1",
            event_type_list()
        );
        let (count, last): (i64, Option<i64>) = sqlx::query_as(sqlx::AssertSqlSafe(events)).bind(since_ms).fetch_one(&mut *snapshot).await?;
        let unresolved: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM order_intents WHERE origin = 'gateway' AND result IS NULL AND at_ms >= $1").bind(unresolved_since_ms).fetch_one(&mut *snapshot).await?;
        snapshot.commit().await?;
        Ok(GatewayDrain { events: u64::try_from(count).unwrap_or(0), last_event_at_ms: last, unresolved_intents: u64::try_from(unresolved).unwrap_or(0) })
    }
}
