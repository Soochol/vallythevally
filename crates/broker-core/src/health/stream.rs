use std::time::Duration;

use contract::health::{HealthCause, HealthState};

use super::{CapState, Mono, ScheduledWindows};

pub const STREAM_SILENCE_LIMIT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamEvent {
    Connected(Mono),
    Frame(Mono),
    Dropped(Mono),
    ConnectFailed(Mono),
    TrafficExpected { expected: bool, at: Mono },
}

#[derive(Debug)]
pub struct StreamHealth {
    silence_limit: Duration,
    windows: ScheduledWindows,
    known: bool,
    connected: bool,
    heard_at: Mono,
    traffic_expected: bool,
    scheduled_end: Option<Mono>,
    shown: CapState,
}

impl StreamHealth {
    pub fn new(windows: ScheduledWindows, now: Mono) -> StreamHealth {
        StreamHealth { silence_limit: STREAM_SILENCE_LIMIT, windows, known: false, connected: false, heard_at: now, traffic_expected: true, scheduled_end: None, shown: CapState::unknown(now) }
    }

    pub fn state(&self) -> CapState {
        self.shown
    }

    pub fn reanchor(&mut self, windows: ScheduledWindows) {
        self.windows = windows;
    }

    pub fn tick(&mut self, now: Mono) -> Option<CapState> {
        self.refresh(now)
    }

    pub fn observe(&mut self, event: StreamEvent) -> Option<CapState> {
        let at = match event {
            StreamEvent::Connected(at) => {
                self.known = true;
                self.connected = true;
                self.heard_at = at;
                at
            }
            StreamEvent::Frame(at) => {
                self.heard_at = at;
                at
            }
            StreamEvent::Dropped(at) | StreamEvent::ConnectFailed(at) => {
                self.known = true;
                self.connected = false;
                self.note_scheduled(at);
                at
            }
            StreamEvent::TrafficExpected { expected, at } => {
                self.traffic_expected = expected;
                self.heard_at = self.heard_at.max(at);
                at
            }
        };
        self.refresh(at)
    }

    fn note_scheduled(&mut self, at: Mono) {
        let grace = self.windows.grace();
        self.scheduled_end = match self.windows.covering_end(at) {
            Some(end) => Some(end),
            None => self.scheduled_end.filter(|end| at < *end + grace),
        };
    }

    fn compute(&self, now: Mono) -> (HealthState, HealthCause, Option<Mono>) {
        let silent = self.traffic_expected && now.saturating_duration_since(self.heard_at) > self.silence_limit;
        if !self.known {
            return (HealthState::Unknown, HealthCause::Upstream, None);
        }
        if self.connected && !silent {
            return (HealthState::Ok, HealthCause::Upstream, None);
        }
        match self.scheduled_end.filter(|end| now < *end + self.windows.grace()) {
            Some(end) => (HealthState::Paused, HealthCause::Scheduled, Some(end)),
            None => (HealthState::Down, HealthCause::Upstream, None),
        }
    }

    fn refresh(&mut self, now: Mono) -> Option<CapState> {
        let (state, cause, retry_at) = self.compute(now);
        let same_label = self.shown.state == state && self.shown.cause == cause;
        if same_label && self.shown.retry_at == retry_at {
            return None;
        }
        let since = if same_label { self.shown.since } else { now };
        self.shown = CapState { state, since, retry_at, cause };
        Some(self.shown)
    }
}
