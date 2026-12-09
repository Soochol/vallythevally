use contract::Broker;
use contract::health::HealthCause;

use super::{CapState, Evidence, Jitter, Mono, RequestHealth, ScheduledWindows, TRADE_POLICY};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TradeEvent {
    Order(Evidence),
    AuthRejected(Mono),
    AuthRestored(Mono),
    SessionLost(Mono),
    SessionReady(Mono),
}

#[derive(Debug)]
pub struct TradeHealth {
    requests: RequestHealth,
}

impl TradeHealth {
    pub fn new(broker: Broker, windows: ScheduledWindows, now: Mono) -> TradeHealth {
        TradeHealth { requests: RequestHealth::new(broker, &TRADE_POLICY, windows, now) }
    }

    pub fn state(&self) -> CapState {
        self.requests.state()
    }

    pub fn requests(&self) -> &RequestHealth {
        &self.requests
    }

    pub fn reanchor(&mut self, windows: ScheduledWindows) {
        self.requests.reanchor(windows);
    }

    pub fn tick(&mut self, now: Mono) -> Option<CapState> {
        self.requests.tick(now)
    }

    pub fn observe(&mut self, event: TradeEvent, jitter: &mut dyn Jitter) -> Option<CapState> {
        match event {
            TradeEvent::Order(evidence) => self.requests.observe(evidence, jitter).changed,
            TradeEvent::AuthRejected(at) => self.requests.block(HealthCause::Auth, at),
            TradeEvent::AuthRestored(at) => self.requests.unblock(HealthCause::Auth, at),
            TradeEvent::SessionLost(at) => self.requests.block(HealthCause::Ours, at),
            TradeEvent::SessionReady(at) => {
                let known = self.requests.mark_known(at);
                self.requests.unblock(HealthCause::Ours, at).or(known)
            }
        }
    }
}
