use std::collections::{HashMap, VecDeque};

pub const SEND_WINDOW_MS: i64 = 1_000;
pub const WINDOW_MARGIN_MS: i64 = 50;
pub const REAL_SENDS_PER_WINDOW: u32 = 5;
pub const KIS_SENDS_PER_WINDOW: u32 = 15;
pub const KIS_WINDOW: &str = "kis";
pub const SCREEN_RESERVED_SLOTS: u32 = 2;
pub const HISTORY_SPARE_SLOTS: u32 = 2;
pub const SCREEN_ACTIVITY_SPAN_MS: i64 = 10_000;
pub const ORDER_WRITE_TRS: [&str; 8] = ["kt10000", "kt10001", "kt10002", "kt10003", "kt10006", "kt10007", "kt10008", "kt10009"];
pub const KIWOOM_ONE_PER_SECOND_LIMIT: u32 = 1;
pub const KIWOOM_ONE_PER_SECOND_TRS: [&str; 3] = ["ka07020", "ka07021", "kt00007"];
pub const KIWOOM_THREE_PER_SECOND_LIMIT: u32 = 3;
pub const KIWOOM_THREE_PER_SECOND_TRS: [&str; 23] = [
    "ka10004", "ka10060", "ka10066", "ka10080", "ka10081", "ka10082", "ka10083", "ka10086", "ka10094",
    "ka11080", "ka11081", "ka11082", "ka11083", "ka11094",
    "ka20005", "ka20006", "ka20007", "ka20008", "ka20019", "ka90005", "ka90008", "ka90010", "ka90013",
];

pub fn kiwoom_real_limit(tr: &str) -> u32 {
    if KIWOOM_ONE_PER_SECOND_TRS.contains(&tr) {
        KIWOOM_ONE_PER_SECOND_LIMIT
    } else if KIWOOM_THREE_PER_SECOND_TRS.contains(&tr) {
        KIWOOM_THREE_PER_SECOND_LIMIT
    } else {
        REAL_SENDS_PER_WINDOW
    }
}

const SPAN_MS: i64 = SEND_WINDOW_MS + WINDOW_MARGIN_MS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Priority {
    Order,
    Screen,
    ScreenBulk,
    Recovery,
    Background,
}

impl Priority {
    pub const fn uses_reserved_slots(self) -> bool {
        matches!(self, Priority::Order | Priority::Screen)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum WindowKey {
    Tr(String),
    OrderWrites,
}

impl WindowKey {
    pub fn of(tr: &str) -> WindowKey {
        if ORDER_WRITE_TRS.contains(&tr) { WindowKey::OrderWrites } else { WindowKey::Tr(tr.to_owned()) }
    }
}

#[derive(Debug)]
struct SendWindow {
    sent: VecDeque<i64>,
    limit: u32,
    held_until: Option<i64>,
    last_screen_send: Option<i64>,
}

impl SendWindow {
    fn new(limit: u32) -> Self {
        SendWindow { sent: VecDeque::new(), limit, held_until: None, last_screen_send: None }
    }

    fn reserved_slots(&self) -> u32 {
        SCREEN_RESERVED_SLOTS.min(self.limit.saturating_sub(1))
    }

    fn screen_active_until(&self, now: i64) -> Option<i64> {
        self.last_screen_send.map(|at| at + SCREEN_ACTIVITY_SPAN_MS).filter(|&until| until > now)
    }

    fn slot_free_at(&self, now: i64, cap: u32) -> Option<i64> {
        let cap = cap.max(1) as usize;
        let first_live = self.sent.partition_point(|&at| at + SPAN_MS <= now);
        let live = self.sent.len() - first_live;
        (live >= cap).then(|| self.sent[first_live + live - cap] + SPAN_MS)
    }

    fn forget_expired(&mut self, now: i64) {
        while self.sent.front().is_some_and(|&at| at + SPAN_MS <= now) {
            self.sent.pop_front();
        }
    }

    fn ready_at(&self, now: i64, priority: Priority) -> Option<i64> {
        let full = self.slot_free_at(now, self.limit);
        let ready = match self.screen_active_until(now).filter(|_| !priority.uses_reserved_slots()) {
            Some(reserve_lifts) => self.slot_free_at(now, self.limit - self.reserved_slots()).map(|beyond_reserve| beyond_reserve.min(reserve_lifts.max(full.unwrap_or(now)))),
            None => full,
        };
        ready.into_iter().chain(self.held_until).max().filter(|&at| at > now)
    }

    fn record(&mut self, now: i64, priority: Priority) {
        self.forget_expired(now);
        self.sent.push_back(now);
        if priority.uses_reserved_slots() {
            self.last_screen_send = Some(now);
        }
    }

    fn hold_until_oldest_leaves(&mut self, now: i64) {
        self.forget_expired(now);
        let oldest = self.sent.front().copied();
        self.held_until = self.held_until.into_iter().chain(oldest.map(|at| at + SPAN_MS)).max();
    }
}

#[derive(Debug, Clone, Copy)]
enum BaseLimit {
    Fixed(u32),
    KiwoomReal,
}

impl BaseLimit {
    fn for_key(self, key: &WindowKey) -> u32 {
        match self {
            BaseLimit::Fixed(limit) => limit,
            BaseLimit::KiwoomReal => match key {
                WindowKey::OrderWrites => REAL_SENDS_PER_WINDOW,
                WindowKey::Tr(tr) => kiwoom_real_limit(tr),
            },
        }
    }
}

#[derive(Debug)]
pub struct RateWindows {
    base: BaseLimit,
    windows: HashMap<WindowKey, SendWindow>,
}

impl Default for RateWindows {
    fn default() -> Self {
        RateWindows::kiwoom_real()
    }
}

impl RateWindows {
    pub fn new(limit: u32) -> RateWindows {
        RateWindows { base: BaseLimit::Fixed(limit.max(1)), windows: HashMap::new() }
    }

    pub fn kiwoom_real() -> RateWindows {
        RateWindows { base: BaseLimit::KiwoomReal, windows: HashMap::new() }
    }

    fn window_mut(&mut self, tr: &str) -> &mut SendWindow {
        let key = WindowKey::of(tr);
        let limit = self.base.for_key(&key);
        self.windows.entry(key).or_insert_with(|| SendWindow::new(limit))
    }

    pub fn ready_at(&self, tr: &str, priority: Priority, now: i64) -> Option<i64> {
        self.windows.get(&WindowKey::of(tr)).and_then(|window| window.ready_at(now, priority))
    }

    pub fn try_send(&mut self, tr: &str, priority: Priority, now: i64) -> Result<(), i64> {
        let window = self.window_mut(tr);
        if let Some(at) = window.ready_at(now, priority) {
            return Err(at);
        }
        window.record(now, priority);
        Ok(())
    }

    pub fn try_send_sparing(&mut self, tr: &str, spare: u32, now: i64) -> Result<(), i64> {
        let window = self.window_mut(tr);
        let spared = window.slot_free_at(now, window.limit.saturating_sub(spare));
        if let Some(at) = window.ready_at(now, Priority::Background).into_iter().chain(spared).max() {
            return Err(at);
        }
        window.record(now, Priority::Background);
        Ok(())
    }

    pub fn rate_limited(&mut self, tr: &str, now: i64) {
        self.window_mut(tr).hold_until_oldest_leaves(now);
    }

    pub fn set_limit(&mut self, tr: &str, limit: u32) {
        let limit = limit.max(1);
        self.windows.entry(WindowKey::of(tr)).or_insert_with(|| SendWindow::new(limit)).limit = limit;
    }

    pub fn forget_idle(&mut self, now: i64) {
        let base = self.base;
        self.windows.retain(|key, window| {
            window.forget_expired(now);
            !window.sent.is_empty() || window.held_until.is_some_and(|at| at > now) || window.screen_active_until(now).is_some() || window.limit != base.for_key(key)
        });
    }
}
