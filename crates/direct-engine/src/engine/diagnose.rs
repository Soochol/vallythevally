use broker_core::reconcile::FailureDecision;
use contract::gateway::{GatewayErrorCode, IdempotencyKey};
use contract::order_diagnostic::{OrderDiagnostic, OrderUnknownCause};

use crate::call::Output;
use crate::event::EngineEvent;

use super::Engine;

impl Engine {
    pub(super) fn diagnose(&mut self, now_ms: i64, key: &IdempotencyKey, sent_at_ms: i64, cause: OrderUnknownCause, out: &mut Vec<Output>) {
        let elapsed_ms = u32::try_from(now_ms.saturating_sub(sent_at_ms).max(0)).unwrap_or(u32::MAX);
        out.push(Output::Event(EngineEvent::OrderDiagnostic { key: key.clone(), diagnostic: OrderDiagnostic { cause, elapsed_ms } }));
    }

    pub(super) fn hand_over_ambiguous(&mut self, now_ms: i64, key: &IdempotencyKey, out: &mut Vec<Output>) {
        if let Some(sent_at_ms) = self.book.unresolved_mut(key).map(|held| held.sent_at_ms) {
            self.diagnose(now_ms, key, sent_at_ms, OrderUnknownCause::ManyCandidates, out);
        }
        self.hand_to_user(key, out);
    }

    pub(super) fn after_probe_failure(&mut self, now_ms: i64, key: &IdempotencyKey, code: GatewayErrorCode, decision: FailureDecision, out: &mut Vec<Output>) {
        if decision != FailureDecision::Manual {
            return;
        }
        if let Some((sent_at_ms, failures)) = self.book.unresolved_mut(key).map(|held| (held.sent_at_ms, held.failures)) {
            self.diagnose(now_ms, key, sent_at_ms, OrderUnknownCause::LookupFailed { code, failures }, out);
        }
        self.hand_to_user(key, out);
    }
}
