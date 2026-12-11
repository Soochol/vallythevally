use contract::health::{CapState as WireCapState, HealthCause, HealthState};

use super::Mono;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CapState {
    pub state: HealthState,
    pub since: Mono,
    pub retry_at: Option<Mono>,
    pub cause: HealthCause,
}

impl CapState {
    pub const fn unknown(since: Mono) -> CapState {
        CapState { state: HealthState::Unknown, since, retry_at: None, cause: HealthCause::Upstream }
    }

    pub fn to_wire(&self, now: Mono, wall_now_ms: i64) -> WireCapState {
        let wall_ms = |at: Mono| wall_now_ms.saturating_add(at.signed_millis_since(now));
        WireCapState { state: self.state, since: wall_ms(self.since), retry_at: self.retry_at.map(wall_ms), cause: self.cause }
    }
}
