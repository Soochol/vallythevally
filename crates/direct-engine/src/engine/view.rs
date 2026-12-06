use broker_core::seats::{BlockReason, KeyId, KeyState, PoolStatus};
use contract::gateway::{GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply};

use crate::call::Output;
use crate::event::{BlockView, EngineEvent, KeyView, PoolView};

use super::Engine;
use super::key::{KeyPhase, ParkReason};

pub(super) fn error(code: GatewayErrorCode) -> GatewayError {
    GatewayError { code, retry_at_ms: None, manual_action_required: false }
}

pub(super) fn failed(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: error(code) }
}

pub(super) fn unknown_outcome() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, retry_at_ms: None, manual_action_required: true } }
}

pub(super) fn as_duplicate(outcome: &GatewayOutcome) -> GatewayOutcome {
    match outcome {
        GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, .. } } => GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate: true } },
        other => other.clone(),
    }
}

pub(super) fn pool_view(status: PoolStatus) -> PoolView {
    match status {
        PoolStatus::Running => PoolView::Running,
        PoolStatus::IpRegistrationNeeded { since_ms } => PoolView::IpRegistrationNeeded { since_ms },
    }
}

pub(super) fn block_view(reason: BlockReason) -> BlockView {
    match reason {
        BlockReason::TokenRejected => BlockView::TokenRejected,
        BlockReason::TokenLost => BlockView::TokenLost,
        BlockReason::InUseElsewhere => BlockView::InUseElsewhere,
    }
}

impl Engine {
    pub(super) fn show_keys(&mut self, out: &mut Vec<Output>) {
        let ids: Vec<KeyId> = self.keys.keys().copied().collect();
        for id in ids {
            let state = self.pool.key_state(&id);
            let Some(entry) = self.keys.get_mut(&id) else { continue };
            let view = match &entry.phase {
                KeyPhase::Authed { .. } => KeyView::Ready,
                KeyPhase::Issuing { .. } | KeyPhase::Backoff { .. } => KeyView::Issuing,
                KeyPhase::Parked(reason) => match (reason, state) {
                    (ParkReason::Disabled, _) | (_, Some(KeyState::Disabled)) => KeyView::Disabled,
                    (_, Some(KeyState::Blocked { reason, since_ms })) => KeyView::Blocked { reason: block_view(reason), since_ms },
                    (ParkReason::TokenRejected | ParkReason::TokenLost | ParkReason::InUseElsewhere | ParkReason::IpRegistrationNeeded | ParkReason::Idle, _) => KeyView::Waiting,
                },
            };
            if entry.shown != Some(view) {
                entry.shown = Some(view);
                out.push(Output::Event(EngineEvent::Key { key: id, view }));
            }
        }
    }
}
