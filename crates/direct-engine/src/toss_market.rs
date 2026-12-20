use broker_core::limit::{Priority, RateWindows};
use contract::SymbolCode;
use toss_core::wire::{TOSS_WS_DECLARE_PER_SEC, TOSS_WS_PING_FRAME, TOSS_WS_PING_INTERVAL_MS, TOSS_WS_PONG_TIMEOUT_MS};
use toss_core::ws::build_declare_message;

const DECLARE_WINDOW: &str = "declare";
const RATE_LIMIT_PAUSE_MS: i64 = 1_000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Keepalive {
    Idle,
    Scheduled { ping_at_ms: i64 },
    AwaitingPong { deadline_ms: i64 },
}

pub struct TossWsSession {
    account_seq: Option<i64>,
    trade: Vec<SymbolCode>,
    orderbook: Vec<SymbolCode>,
    declared_payload: Option<String>,
    dirty: bool,
    declare_windows: RateWindows,
    declare_retry_ms: Option<i64>,
    keepalive: Keepalive,
}

impl Default for TossWsSession {
    fn default() -> TossWsSession {
        TossWsSession::new()
    }
}

impl TossWsSession {
    pub fn new() -> TossWsSession {
        TossWsSession {
            account_seq: None,
            trade: Vec::new(),
            orderbook: Vec::new(),
            declared_payload: None,
            dirty: true,
            declare_windows: RateWindows::new(TOSS_WS_DECLARE_PER_SEC),
            declare_retry_ms: None,
            keepalive: Keepalive::Idle,
        }
    }

    pub fn set_targets(&mut self, account_seq: Option<i64>, trade: Vec<SymbolCode>, orderbook: Vec<SymbolCode>) {
        self.account_seq = account_seq;
        self.trade = trade;
        self.orderbook = orderbook;
        let payload = build_declare_message(self.account_seq, &self.trade, &self.orderbook);
        if self.declared_payload.as_deref() == Some(payload.as_str()) {
            self.dirty = false;
            self.declare_retry_ms = None;
        } else {
            self.dirty = true;
        }
    }

    pub fn set_account_seq(&mut self, account_seq: Option<i64>) {
        if self.account_seq == account_seq {
            return;
        }
        let trade = std::mem::take(&mut self.trade);
        let orderbook = std::mem::take(&mut self.orderbook);
        self.set_targets(account_seq, trade, orderbook);
    }

    pub fn flush(&mut self, now_ms: i64) -> Option<String> {
        if self.dirty && self.declare_retry_ms.is_none_or(|at| at <= now_ms) {
            match self.declare_windows.try_send(DECLARE_WINDOW, Priority::Order, now_ms) {
                Ok(()) => {
                    let payload = build_declare_message(self.account_seq, &self.trade, &self.orderbook);
                    self.declared_payload = Some(payload.clone());
                    self.dirty = false;
                    self.declare_retry_ms = None;
                    if !matches!(self.keepalive, Keepalive::AwaitingPong { .. }) {
                        self.keepalive = Keepalive::Scheduled { ping_at_ms: now_ms + TOSS_WS_PING_INTERVAL_MS };
                    }
                    return Some(payload);
                }
                Err(at_ms) => {
                    self.declare_retry_ms = Some(at_ms);
                }
            }
        }
        if matches!(self.keepalive, Keepalive::Scheduled { ping_at_ms } if ping_at_ms <= now_ms) {
            self.keepalive = Keepalive::AwaitingPong { deadline_ms: now_ms + TOSS_WS_PONG_TIMEOUT_MS };
            return Some(TOSS_WS_PING_FRAME.to_owned());
        }
        None
    }

    pub fn on_pong(&mut self, now_ms: i64) {
        if matches!(self.keepalive, Keepalive::AwaitingPong { .. }) {
            self.keepalive = Keepalive::Scheduled { ping_at_ms: now_ms + TOSS_WS_PING_INTERVAL_MS };
        }
    }

    pub fn timed_out(&self, now_ms: i64) -> bool {
        matches!(self.keepalive, Keepalive::AwaitingPong { deadline_ms } if deadline_ms <= now_ms)
    }

    pub fn on_rate_limited(&mut self, now_ms: i64) {
        self.dirty = true;
        self.declared_payload = None;
        self.declare_windows.rate_limited(DECLARE_WINDOW, now_ms);
        let pause = now_ms + RATE_LIMIT_PAUSE_MS;
        self.declare_retry_ms = Some(self.declare_retry_ms.map_or(pause, |prev| prev.max(pause)));
    }

    pub fn reset(&mut self) {
        self.declared_payload = None;
        self.dirty = true;
        self.declare_retry_ms = None;
        self.keepalive = Keepalive::Idle;
    }

    pub fn forget_idle(&mut self, now_ms: i64) {
        self.declare_windows.forget_idle(now_ms);
    }

    pub fn next_wake_ms(&self) -> Option<i64> {
        let declare = self.dirty.then_some(self.declare_retry_ms).flatten();
        let keepalive = match self.keepalive {
            Keepalive::Idle => None,
            Keepalive::Scheduled { ping_at_ms } => Some(ping_at_ms),
            Keepalive::AwaitingPong { deadline_ms } => Some(deadline_ms),
        };
        declare.into_iter().chain(keepalive).min()
    }
}
