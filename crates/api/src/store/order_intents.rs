use contract::audit::{OrderAuditOrigin, OrderAuditResult, OrderIntentKind};
use contract::gateway::{IdempotencyKey, OrderCommand, OrderNo};
use contract::order_diagnostic::OrderDiagnostic;
use contract::orders_user::{ORDER_ANSWER_LATEST_MS, OrderLedgerResult, OrderLedgerSnapshot};

pub const ORDER_LEDGER_WINDOW_MS: i64 = contract::audit::UNRESOLVED_ORDER_WINDOW_MS;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewOrderIntent {
    pub key: IdempotencyKey,
    pub command: OrderCommand,
    pub origin: OrderAuditOrigin,
    pub confirm_high_value: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderIntentOutcome {
    Recorded,
    Duplicate,
    Conflict,
    UnknownPending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderResultOutcome {
    Recorded,
    NotFound,
    Conflict,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderSendStartOutcome {
    Marked,
    Closed,
    NotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderDiagnosticOutcome {
    Recorded,
    Repeated,
    NotFound,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OrderLedgerRead {
    pub snapshot: OrderLedgerSnapshot,
    pub results: Vec<OrderLedgerResult>,
}

impl OrderLedgerRead {
    pub fn result_of(&self, key: &IdempotencyKey) -> Option<&OrderAuditResult> {
        self.results.iter().find(|settled| settled.idempotency_key == *key).map(|settled| &settled.result)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Settlement {
    Close,
    Replace,
    Same,
    Conflict,
    StayOpen,
}

impl Settlement {
    pub(super) fn of(kind: OrderIntentKind, settled: Option<&OrderAuditResult>, incoming: &OrderAuditResult) -> Self {
        match settled {
            None if incoming.settles(kind) => Settlement::Close,
            None => Settlement::StayOpen,
            Some(settled) if settled == incoming => Settlement::Same,
            Some(settled) if incoming.replaces(settled) => Settlement::Replace,
            Some(_) => Settlement::Conflict,
        }
    }

    pub(super) const fn writes(self) -> bool {
        matches!(self, Settlement::Close | Settlement::Replace)
    }
}

pub(super) fn command_text(command: &OrderCommand) -> String {
    serde_json::to_string(command).expect("주문 명령은 늘 JSON이 된다")
}

pub(super) fn result_text(result: &OrderAuditResult) -> String {
    serde_json::to_string(result).expect("주문 결과는 늘 JSON이 된다")
}

pub(super) const fn needs_fence(kind: OrderIntentKind) -> bool {
    kind.is_place()
}

pub(super) fn answer_overdue_before(now_ms: i64) -> i64 {
    now_ms.saturating_sub(ORDER_ANSWER_LATEST_MS)
}

pub(super) fn answer_left_ms(at_ms: i64, now_ms: i64) -> i64 {
    at_ms.saturating_add(ORDER_ANSWER_LATEST_MS).saturating_sub(now_ms).max(0)
}

pub(super) fn diagnostics_with(held: &str, diagnostic: OrderDiagnostic) -> Result<Option<String>, serde_json::Error> {
    let mut kept: Vec<OrderDiagnostic> = serde_json::from_str(held)?;
    if kept.contains(&diagnostic) {
        return Ok(None);
    }
    kept.push(diagnostic);
    serde_json::to_string(&kept).map(Some)
}

pub(super) fn window_start(now_ms: i64) -> i64 {
    now_ms.saturating_sub(ORDER_LEDGER_WINDOW_MS)
}

pub(super) fn push_claimed(claimed: &mut Vec<OrderNo>, result: &OrderAuditResult) {
    if let Some(order_no) = result.order_no().filter(|order_no| !claimed.contains(order_no)) {
        claimed.push(order_no.clone());
    }
}
