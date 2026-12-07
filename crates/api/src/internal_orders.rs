use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use contract::audit::{AuditEvent, AuditRecord, MAX_AUDIT_PAGE, OrderUnresolvedList, UNRESOLVED_ORDER_WINDOW_MS, unresolved_list};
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

fn readable_entries(account: AccountId, records: &[AuditRecord]) -> Vec<(i64, AuditEvent)> {
    let mut entries = Vec::with_capacity(records.len());
    for record in records {
        match record.entry() {
            Ok(entry) => entries.push((entry.at_ms, entry.event)),
            Err(failure) => tracing::warn!(account = %account.to_base64url(), seq = record.seq, %failure, "읽지 못한 감사 기록을 건너뛴다"),
        }
    }
    entries
}

pub(crate) async fn scan_order_events(state: &AppState, account: AccountId, now_ms: i64) -> Result<Vec<(i64, AuditEvent)>, ApiError> {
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
        let mut entries = readable_entries(account, &segment.records);
        let reaches_past_window = entries.first().is_some_and(|(at_ms, _)| now_ms.saturating_sub(*at_ms) > UNRESOLVED_ORDER_WINDOW_MS);
        entries.append(&mut events);
        events = entries;
        if reaches_past_window {
            break;
        }
        upper = after;
    }
    Ok(events)
}

async fn unresolved(State(state): Shared, headers: HeaderMap, Query(query): Query<UnresolvedQuery>) -> Result<Json<OrderUnresolvedList>, ApiError> {
    state.require_internal(&headers)?;
    let account = AccountId::from_base64url(&query.account).map_err(|_| ApiError::invalid_request("계정 형식이 맞지 않습니다"))?;
    let now_ms = state.clock.now_ms();
    let events = scan_order_events(&state, account, now_ms).await?;
    Ok(Json(unresolved_list(events.iter().map(|(at_ms, event)| (*at_ms, event)), now_ms)))
}

#[cfg(test)]
mod tests {
    use contract::audit::{AuditEntry, AuditHash};

    use super::*;

    fn record(seq: i64, entry: String) -> AuditRecord {
        AuditRecord { seq, prev_hash: AuditHash::GENESIS, hash: AuditHash::GENESIS, entry }
    }

    #[test]
    fn a_record_that_cannot_be_read_is_skipped_and_the_rest_of_the_list_survives() {
        let readable = AuditEntry { seq: 1, at_ms: 5_000, device_key: None, event: AuditEvent::OrderSwitch { enabled: true } };
        let records = [record(1, readable.to_text()), record(2, "{not an audit entry".to_owned()), record(3, readable.to_text())];
        let entries = readable_entries(AccountId::from_bytes([1; 16]), &records);
        assert_eq!(entries, vec![(5_000, AuditEvent::OrderSwitch { enabled: true }); 2]);
    }
}
