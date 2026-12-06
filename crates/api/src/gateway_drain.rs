use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use contract::audit::UNRESOLVED_ORDER_WINDOW_MS;

use crate::app::{AppState, Shared};
use crate::error::ApiError;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/internal/v1/gateway/drain-status", get(drain_status))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DrainQuery {
    since_ms: i64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DrainStatus {
    gateway_events: u64,
    last_gateway_event_at_ms: Option<i64>,
    unresolved_gateway_intents: u64,
}

async fn drain_status(State(state): Shared, headers: HeaderMap, Query(query): Query<DrainQuery>) -> Result<Json<DrainStatus>, ApiError> {
    state.require_internal(&headers)?;
    let unresolved_since_ms = state.clock.now_ms().saturating_sub(UNRESOLVED_ORDER_WINDOW_MS);
    let drain = state.store.gateway_drain(query.since_ms, unresolved_since_ms).await?;
    Ok(Json(DrainStatus { gateway_events: drain.events, last_gateway_event_at_ms: drain.last_event_at_ms, unresolved_gateway_intents: drain.unresolved_intents }))
}

#[cfg(test)]
mod tests {
    use contract::audit::{AuditEvent, GatewayAuditRecord, OrderAuditResult, OrderAuditOrigin};
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
    use contract::ticket::AccountId;
    use contract::{Broker, SymbolCode};

    use crate::store::{GATEWAY_EVENT_TYPES, is_gateway_event};

    fn command() -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
    }

    #[test]
    fn the_sql_event_names_are_exactly_the_gateway_exclusive_events() {
        let key = IdempotencyKey::parse("order-key-000000001").unwrap();
        let events = [
            (AuditEvent::BrokerConnected { broker: Broker::Kiwoom, key_fingerprint: contract::envelope::BrokerKeyFingerprint::of(Broker::Kiwoom, &contract::secret::SecretText::new("synthetic-app-key".to_owned())) }, true),
            (AuditEvent::BrokerDisconnected { broker: Broker::Kiwoom }, true),
            (AuditEvent::OrderIntent { idempotency_key: key.clone(), command: command() }, true),
            (AuditEvent::OrderSwitch { enabled: true }, false),
            (AuditEvent::OrderResult { idempotency_key: key.clone(), result: OrderAuditResult::Accepted { order_no: OrderNo::parse("1").unwrap() } }, false),
            (AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::App, idempotency_key: key, command: command() }, false),
            (AuditEvent::Logout, false),
            (AuditEvent::DeviceKeyBound, false),
        ];
        let account = AccountId::from_bytes([1; 16]);
        for (event, counted) in events {
            assert_eq!(is_gateway_event(&event), counted, "{event:?}");
            if counted {
                assert!(GatewayAuditRecord { account, device_key: None, at_ms: 1, event }.from_gateway());
            }
        }
        assert_eq!(GATEWAY_EVENT_TYPES.len(), 3);
    }
}
