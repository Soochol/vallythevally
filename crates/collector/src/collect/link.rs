use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::time::Duration;

use serde_json::{Map, Value};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

use crate::protocol::{Batch, Command, Event, HubTapLine, ProtocolError, QuoteLagMinute, Rejection, SessionState};

pub type Incoming = Result<Command, ProtocolError>;
pub type Commands = mpsc::UnboundedReceiver<Incoming>;

pub struct LoopProgress {
    origin: Instant,
    last_ms: AtomicU64,
}

impl LoopProgress {
    pub fn new() -> LoopProgress {
        LoopProgress {
            origin: Instant::now(),
            last_ms: AtomicU64::new(0),
        }
    }

    pub fn touch(&self) {
        let now_ms = Instant::now().saturating_duration_since(self.origin).as_millis() as u64;
        self.last_ms.store(now_ms, Ordering::Release);
    }

    pub fn elapsed(&self) -> Duration {
        let now_ms = Instant::now().saturating_duration_since(self.origin).as_millis() as u64;
        let last_ms = self.last_ms.load(Ordering::Acquire);
        Duration::from_millis(now_ms.saturating_sub(last_ms))
    }
}

impl Default for LoopProgress {
    fn default() -> LoopProgress {
        LoopProgress::new()
    }
}

enum EventSink {
    Sync(Sender<Event>),
    Async(mpsc::UnboundedSender<Event>),
}

impl EventSink {
    fn send(&self, event: Event) {
        match self {
            EventSink::Sync(sink) => {
                let _ = sink.send(event);
            }
            EventSink::Async(sink) => {
                let _ = sink.send(event);
            }
        }
    }
}

struct EventChannel {
    sink: EventSink,
    heartbeats_open: bool,
}

#[derive(Clone, Default)]
pub struct Events {
    channel: Option<Arc<Mutex<EventChannel>>>,
}

impl Events {
    pub fn none() -> Events {
        Events { channel: None }
    }

    pub fn to(sink: Sender<Event>) -> Events {
        Events { channel: Some(Arc::new(Mutex::new(EventChannel { sink: EventSink::Sync(sink), heartbeats_open: true }))) }
    }

    pub fn to_unbounded(sink: mpsc::UnboundedSender<Event>) -> Events {
        Events { channel: Some(Arc::new(Mutex::new(EventChannel { sink: EventSink::Async(sink), heartbeats_open: true }))) }
    }

    pub fn enabled(&self) -> bool {
        self.channel.is_some()
    }

    pub fn emit(&self, event: Event) {
        if let Some(channel) = &self.channel {
            channel.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).sink.send(event);
        }
    }

    pub fn close_heartbeats(&self) {
        if let Some(channel) = &self.channel {
            channel.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).heartbeats_open = false;
        }
    }

    pub fn registered(&self, batch: Batch, replay: bool, rejection: Option<Rejection>) {
        self.emit(Event::Registered { batch, ok: rejection.is_none(), replay, rejection });
    }

    pub fn unregistered(&self, batch: Batch, rejection: Option<Rejection>) {
        self.emit(Event::Unregistered { batch, ok: rejection.is_none(), rejection });
    }

    pub fn live(&self) {
        self.emit(Event::Live);
    }

    pub fn down(&self, reason: &str) {
        self.emit(Event::Down { reason: reason.to_owned() });
    }

    pub fn token_invalid(&self, generation: u64) {
        self.emit(Event::TokenInvalid { generation });
    }

    pub fn market_open(&self, recv_ms: i64, values: Map<String, Value>) {
        self.emit(Event::MarketOpen { recv_ms, values });
    }

    pub fn halted(&self, reason: &str, action: &str) {
        self.emit(Event::Halted { reason: reason.to_owned(), action: action.to_owned() });
    }

    pub fn hub_tap(&self, line: HubTapLine) {
        self.emit(Event::HubTap(line));
    }

    pub fn quote_lag(&self, minute: QuoteLagMinute) {
        self.emit(Event::QuoteLag(minute));
    }

    pub fn feed_late(&self, behind_secs: u32) {
        self.emit(Event::FeedLate { behind_secs });
    }

    pub fn heartbeat(&self, frames: u64, bytes: u64, state: SessionState) {
        if let Some(channel) = &self.channel {
            let guard = channel.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.heartbeats_open {
                guard.sink.send(Event::Heartbeat { frames, bytes, state });
            }
        }
    }
}

pub struct ChildLink {
    pub commands: Commands,
    pub events: Events,
    pub state: watch::Sender<SessionState>,
    pub progress: Arc<LoopProgress>,
}
