use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use contract::audit::{AuditEvent, MAX_AUDIT_PAGE, OrderUnresolvedList, UNRESOLVED_ORDER_WINDOW_MS, unresolved_orders};
use contract::ticket::AccountId;

use crate::app::{AppState, Shared};
use crate::error::ApiError;

pub const MAX_SCAN_PAGES: usize = 20;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/internal/v1/orders/unresolved", get(unresolved))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct UnresolvedQuery {
    account: String,
}

async fn unresolved(State(state): Shared, headers: HeaderMap, Query(query): Query<UnresolvedQuery>) -> Result<Json<OrderUnresolvedList>, ApiError> {
    state.require_internal(&headers)?;
    let account = AccountId::from_base64url(&query.account).map_err(|_| ApiError::invalid_request("계정 형식이 맞지 않습니다"))?;
    let now_ms = state.clock.now_ms();
    let head = state.store.audit_page(account, i64::MAX, 1).await?.head_seq;
    let page = i64::try_from(MAX_AUDIT_PAGE).unwrap_or(i64::MAX);
    let mut events: Vec<(i64, AuditEvent)> = Vec::new();
    let mut upper = head;
    for _ in 0..MAX_SCAN_PAGES {
        if upper <= 0 {
            break;
        }
        let after = (upper - page).max(0);
        let limit = usize::try_from(upper - after).unwrap_or(MAX_AUDIT_PAGE);
        let segment = state.store.audit_page(account, after, limit).await?;
        let mut entries = Vec::with_capacity(segment.records.len());
        for record in &segment.records {
            let entry = record.entry().map_err(|_| ApiError::invalid_request("감사 기록을 읽지 못했습니다"))?;
            entries.push((entry.at_ms, entry.event));
        }
        let reaches_past_window = entries.first().is_some_and(|(at_ms, _)| now_ms.saturating_sub(*at_ms) > UNRESOLVED_ORDER_WINDOW_MS);
        entries.append(&mut events);
        events = entries;
        if reaches_past_window {
            break;
        }
        upper = after;
    }
    Ok(Json(OrderUnresolvedList { orders: unresolved_orders(events.iter().map(|(at_ms, event)| (*at_ms, event)), now_ms) }))
}
