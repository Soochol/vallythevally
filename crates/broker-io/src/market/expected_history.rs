use std::collections::{HashMap, VecDeque};

use domain::{KstDate, KstTime, Price, StockCode, TimeOfDay, Venue, Volume};

use crate::market::vi::{ACTIVE_LIMIT_SECS, ViSessionInfo, markets_for_venue, normalize_vi_alert};
use crate::market_source::stream::Exchange;
use crate::market_source::vi::{ViAlert, ViDirection, ViMarket};

pub const MAX_CALL_AUCTION_POINTS: usize = 1_800;
pub const MAX_VI_POINTS: usize = 300;
const MAX_SESSIONS: usize = 2_000;
const MAX_EARLY_TRADES: usize = 320;

const fn clock(hour: u32, minute: u32) -> TimeOfDay {
    match TimeOfDay::hms(hour, minute, 0) {
        Some(time) => time,
        None => panic!("올바른 시각"),
    }
}

pub const KRX_OPENING_START: TimeOfDay = clock(8, 30);
pub const KRX_OPENING_END: TimeOfDay = clock(9, 0);
pub const KRX_CLOSING_START: TimeOfDay = clock(15, 20);
pub const KRX_CLOSING_END: TimeOfDay = clock(15, 30);
pub const KRX_CLOSING_MAX_END: TimeOfDay = clock(15, 33);
pub const NXT_AFTER_START: TimeOfDay = clock(15, 30);
pub const NXT_AFTER_END: TimeOfDay = clock(15, 40);

pub fn won(price: Price) -> f64 {
    price.centi() as f64 / 100.0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CallAuctionKind {
    Opening,
    Closing,
    NxtAfter,
}

impl CallAuctionKind {
    pub fn market(self) -> ViMarket {
        match self {
            CallAuctionKind::Opening | CallAuctionKind::Closing => ViMarket::Krx,
            CallAuctionKind::NxtAfter => ViMarket::Nxt,
        }
    }

    pub fn window(self) -> (TimeOfDay, TimeOfDay) {
        match self {
            CallAuctionKind::Opening => (KRX_OPENING_START, KRX_OPENING_END),
            CallAuctionKind::Closing => (KRX_CLOSING_START, KRX_CLOSING_END),
            CallAuctionKind::NxtAfter => (NXT_AFTER_START, NXT_AFTER_END),
        }
    }

    pub fn hard_end(self) -> TimeOfDay {
        match self {
            CallAuctionKind::Closing => KRX_CLOSING_MAX_END,
            CallAuctionKind::Opening | CallAuctionKind::NxtAfter => self.window().1,
        }
    }

    pub fn contains(self, time: TimeOfDay) -> bool {
        let (start, end) = self.window();
        time >= start && time < end
    }

    pub fn as_str(self) -> &'static str {
        match self {
            CallAuctionKind::Opening => "opening",
            CallAuctionKind::Closing => "closing",
            CallAuctionKind::NxtAfter => "nxt_after",
        }
    }
}

pub fn call_auction_for_expected(time: TimeOfDay, nxt_enabled: bool, krx_closed: bool) -> Option<CallAuctionKind> {
    if CallAuctionKind::Opening.contains(time) {
        return Some(CallAuctionKind::Opening);
    }
    if CallAuctionKind::Closing.contains(time) || (time >= KRX_CLOSING_END && time < KRX_CLOSING_MAX_END && !krx_closed) {
        return Some(CallAuctionKind::Closing);
    }
    if CallAuctionKind::NxtAfter.contains(time) && nxt_enabled {
        return Some(CallAuctionKind::NxtAfter);
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ExpectedSessionKey {
    CallAuction {
        code: StockCode,
        market: ViMarket,
        day: KstDate,
        kind: CallAuctionKind,
    },
    Vi {
        code: StockCode,
        market: ViMarket,
        triggered_at: KstTime,
    },
}

impl ExpectedSessionKey {
    pub fn code(self) -> StockCode {
        match self {
            ExpectedSessionKey::CallAuction { code, .. } | ExpectedSessionKey::Vi { code, .. } => code,
        }
    }

    pub fn market(self) -> ViMarket {
        match self {
            ExpectedSessionKey::CallAuction { market, .. } | ExpectedSessionKey::Vi { market, .. } => market,
        }
    }

    pub fn day(self) -> KstDate {
        match self {
            ExpectedSessionKey::CallAuction { day, .. } => day,
            ExpectedSessionKey::Vi { triggered_at, .. } => triggered_at.kst_date(),
        }
    }

    pub fn id(self) -> String {
        let market = match self.market() {
            ViMarket::Krx => "krx",
            ViMarket::Nxt => "nxt",
        };
        match self {
            ExpectedSessionKey::CallAuction { code, day, kind, .. } => {
                format!("{}:{market}:{day}:{}", code.as_str(), kind.as_str())
            }
            ExpectedSessionKey::Vi { code, triggered_at, .. } => {
                format!("{}:{market}:{}:vi:{}", code.as_str(), triggered_at.kst_date(), triggered_at.unix())
            }
        }
    }

    fn max_points(self) -> usize {
        match self {
            ExpectedSessionKey::CallAuction { .. } => MAX_CALL_AUCTION_POINTS,
            ExpectedSessionKey::Vi { .. } => MAX_VI_POINTS,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BoardPoint {
    pub t: KstTime,
    pub price: Price,
    pub qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BoardOutcome {
    pub t: KstTime,
    pub price: Price,
    pub qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BoardViMeta {
    pub direction: Option<ViDirection>,
    pub trigger_price: Option<Price>,
    pub base: Option<Price>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardSession {
    pub key: ExpectedSessionKey,
    pub vi: Option<BoardViMeta>,
    pub started_at: KstTime,
    pub ended_at: Option<KstTime>,
    pub ended_by_expiry: bool,
    pub active: bool,
    pub outcome: Option<BoardOutcome>,
    pub points: Vec<BoardPoint>,
}

#[derive(Debug, Clone)]
struct StoredSession {
    key: ExpectedSessionKey,
    vi: Option<BoardViMeta>,
    started_at: KstTime,
    ended_at: Option<KstTime>,
    ended_by_expiry: bool,
    active: bool,
    outcome: Option<BoardOutcome>,
    early_trades: VecDeque<BoardOutcome>,
    points: VecDeque<BoardPoint>,
    last_touch: u64,
}

impl StoredSession {
    fn is_active_at(&self, now: KstTime) -> bool {
        match self.key {
            ExpectedSessionKey::CallAuction { day, kind, .. } => {
                let hard_end = KstTime::from_kst_civil(day, kind.hard_end());
                self.active && now < hard_end
            }
            ExpectedSessionKey::Vi { .. } => self.active,
        }
    }

    fn snapshot(&self, now: KstTime) -> BoardSession {
        let (active, ended_at, ended_by_expiry) = match self.key {
            ExpectedSessionKey::CallAuction { day, kind, .. } => {
                let hard_end = KstTime::from_kst_civil(day, kind.hard_end());
                if now >= hard_end || !self.active {
                    (false, self.ended_at.or(Some(hard_end)), false)
                } else {
                    (true, self.ended_at, false)
                }
            }
            ExpectedSessionKey::Vi { .. } => (self.active, self.ended_at, self.ended_by_expiry),
        };
        BoardSession {
            key: self.key,
            vi: self.vi,
            started_at: self.started_at,
            ended_at,
            ended_by_expiry,
            active,
            outcome: self.outcome,
            points: self.points.iter().copied().collect(),
        }
    }
}

#[derive(Debug, Default)]
pub struct ExpectedHistoryBoard {
    sessions: HashMap<ExpectedSessionKey, StoredSession>,
    by_code: HashMap<StockCode, Vec<ExpectedSessionKey>>,
    touch_seq: u64,
}

impl ExpectedHistoryBoard {
    pub fn apply_vi_alert(&mut self, alert: &ViAlert, now: KstTime) {
        let Some(norm) = normalize_vi_alert(alert, now) else {
            return;
        };
        let info = ViSessionInfo {
            active: norm.active,
            direction: alert.direction,
            trigger_price: alert.trigger_price,
            base: alert.static_base,
            triggered_at: Some(norm.triggered_at),
            released_at: norm.released_at,
        };
        self.sync_vi(alert.code, alert.market, info, now);
    }

    pub fn sync_vi(&mut self, code: StockCode, market: ViMarket, info: ViSessionInfo, now: KstTime) {
        let Some(triggered_at) = info.triggered_at else {
            return;
        };
        let released_at = info.released_at.filter(|&rel| rel >= triggered_at);
        let sanitized = ViSessionInfo { released_at, ..info };
        self.upsert_vi(code, market, sanitized, now);
    }

    fn upsert_vi(&mut self, code: StockCode, market: ViMarket, info: ViSessionInfo, now: KstTime) {
        let Some(triggered_at) = info.triggered_at else {
            return;
        };
        self.close_prior_vis(code, market, triggered_at);
        let newer_start = self.next_vi_start_after(code, market, triggered_at);
        let active_until = triggered_at.plus_secs(ACTIVE_LIMIT_SECS);
        let active = info.active && newer_start.is_none();
        let incoming_end = match (info.released_at, newer_start) {
            (Some(rel), Some(next)) if rel > next => Some(next),
            (Some(rel), _) => Some(rel),
            (None, Some(next)) => Some(active_until.min(next)),
            (None, None) => (!active).then_some(active_until),
        };
        let ended_by_expiry = info.released_at.is_none() && incoming_end.is_some();
        let key = ExpectedSessionKey::Vi { code, market, triggered_at };
        let touch = self.next_touch();
        let is_new = !self.sessions.contains_key(&key);
        match self.sessions.get_mut(&key) {
            Some(session) => {
                let prev = session.vi;
                session.vi = Some(BoardViMeta {
                    direction: info.direction.or_else(|| prev.and_then(|meta| meta.direction)),
                    trigger_price: info.trigger_price.or_else(|| prev.and_then(|meta| meta.trigger_price)),
                    base: info.base.or_else(|| prev.and_then(|meta| meta.base)),
                });
                if !active || session.ended_at.is_none() {
                    session.active = active;
                }
                if let Some(ended) = incoming_end {
                    let should_update = !ended_by_expiry
                        || session.ended_at.is_none()
                        || session.ended_at.is_some_and(|prev_end| prev_end > ended && (session.ended_by_expiry || newer_start == Some(ended)));
                    if should_update {
                        session.ended_at = Some(ended);
                        session.ended_by_expiry = ended_by_expiry;
                    }
                }
                reconcile_vi_outcome(session, newer_start);
                session.last_touch = touch;
            }
            None => {
                let stored = StoredSession {
                    key,
                    vi: Some(BoardViMeta {
                        direction: info.direction,
                        trigger_price: info.trigger_price,
                        base: info.base,
                    }),
                    started_at: triggered_at,
                    ended_at: incoming_end,
                    ended_by_expiry,
                    active,
                    outcome: None,
                    early_trades: VecDeque::new(),
                    points: VecDeque::new(),
                    last_touch: touch,
                };
                self.insert_session(key, stored, now);
            }
        }
        if is_new {
            self.evict_over_limit(now);
        }
    }

    pub fn record_vi_expected(&mut self, code: StockCode, market: ViMarket, triggered_at: KstTime, price: Price, qty: Volume, at: KstTime) -> bool {
        if price.centi() == 0 || at < triggered_at {
            return false;
        }
        let key = ExpectedSessionKey::Vi { code, market, triggered_at };
        let touch = self.next_touch();
        let Some(session) = self.sessions.get_mut(&key) else {
            return false;
        };
        if !session.active {
            return false;
        }
        let inserted = push_second_bucket(&mut session.points, BoardPoint { t: at, price, qty }, key.max_points());
        if inserted {
            session.last_touch = touch;
        }
        inserted
    }

    pub fn record_call_auction_expected(&mut self, code: StockCode, kind: CallAuctionKind, price: Price, qty: Volume, at: KstTime) -> bool {
        let tod = at.kst_time_of_day();
        let (start_tod, _) = kind.window();
        if price.centi() == 0 || tod < start_tod || tod >= kind.hard_end() {
            return false;
        }
        let day = at.kst_date();
        let market = kind.market();
        let key = ExpectedSessionKey::CallAuction { code, market, day, kind };
        if self.sessions.get(&key).is_some_and(|session| !session.active) {
            return false;
        }
        let touch = self.next_touch();
        let is_new = !self.sessions.contains_key(&key);
        if is_new {
            self.insert_session(
                key,
                StoredSession {
                    key,
                    vi: None,
                    started_at: KstTime::from_kst_civil(day, start_tod),
                    ended_at: None,
                    ended_by_expiry: false,
                    active: true,
                    outcome: None,
                    early_trades: VecDeque::new(),
                    points: VecDeque::new(),
                    last_touch: touch,
                },
                at,
            );
        }
        let inserted = match self.sessions.get_mut(&key) {
            Some(session) => {
                let ok = push_second_bucket(&mut session.points, BoardPoint { t: at, price, qty }, key.max_points());
                if ok {
                    session.last_touch = touch;
                }
                ok
            }
            None => false,
        };
        if is_new {
            self.evict_over_limit(at);
        }
        inserted
    }

    pub fn record_trade_outcome(&mut self, code: StockCode, exchange: Option<Exchange>, price: Price, qty: Volume, at: KstTime) {
        if price.centi() == 0 {
            return;
        }
        let Some(keys) = self.by_code.get(&code) else {
            return;
        };
        let day = at.kst_date();
        let outcome = BoardOutcome { t: at, price, qty };
        for &key in keys {
            if key.day() != day || !exchange_matches_market(exchange, key.market()) {
                continue;
            }
            let next_vi_start = match key {
                ExpectedSessionKey::Vi { market, triggered_at, .. } => next_vi_start_in_keys(keys, market, triggered_at),
                ExpectedSessionKey::CallAuction { .. } => None,
            };
            let Some(session) = self.sessions.get_mut(&key) else {
                continue;
            };
            if session.outcome.is_some() {
                continue;
            }
            match key {
                ExpectedSessionKey::CallAuction { kind, .. } => {
                    let (_, end_tod) = kind.window();
                    let window_end = KstTime::from_kst_civil(day, end_tod);
                    let in_window = match kind {
                        CallAuctionKind::Closing => at >= window_end && at < KstTime::from_kst_civil(day, kind.hard_end()),
                        CallAuctionKind::Opening | CallAuctionKind::NxtAfter => at >= window_end,
                    };
                    if in_window {
                        session.active = false;
                        session.ended_at = Some(match kind {
                            CallAuctionKind::Closing => at,
                            CallAuctionKind::Opening | CallAuctionKind::NxtAfter => window_end,
                        });
                        session.ended_by_expiry = false;
                        session.outcome = Some(outcome);
                    }
                }
                ExpectedSessionKey::Vi { .. } => {
                    if next_vi_start.is_some_and(|next| at >= next) {
                        continue;
                    }
                    if session.active {
                        if at >= session.started_at {
                            record_early_trade(&mut session.early_trades, outcome);
                        }
                    } else if let Some(ended_at) = session.ended_at
                        && at >= ended_at
                    {
                        session.outcome = Some(outcome);
                    }
                }
            }
        }
    }

    pub fn sessions_for(&self, code: StockCode, venue: Venue, day: KstDate, now: KstTime) -> Vec<BoardSession> {
        let Some(keys) = self.by_code.get(&code) else {
            return Vec::new();
        };
        let markets = markets_for_venue(venue);
        let mut sessions: Vec<BoardSession> = keys
            .iter()
            .filter(|key| key.day() == day && markets.contains(&key.market()))
            .filter_map(|key| self.sessions.get(key))
            .map(|session| session.snapshot(now))
            .collect();
        sessions.sort_by_key(|session| (session.started_at, session.key.market(), session_order(session.key)));
        sessions
    }

    pub fn clear(&mut self) {
        self.sessions.clear();
        self.by_code.clear();
        self.touch_seq = 0;
    }

    fn next_touch(&mut self) -> u64 {
        self.touch_seq += 1;
        self.touch_seq
    }

    fn insert_session(&mut self, key: ExpectedSessionKey, session: StoredSession, _now: KstTime) {
        self.sessions.insert(key, session);
        let entry = self.by_code.entry(key.code()).or_default();
        if !entry.contains(&key) {
            entry.push(key);
        }
    }

    fn next_vi_start_after(&self, code: StockCode, market: ViMarket, triggered_at: KstTime) -> Option<KstTime> {
        next_vi_start_in_keys(self.by_code.get(&code)?, market, triggered_at)
    }

    fn close_prior_vis(&mut self, code: StockCode, market: ViMarket, new_triggered_at: KstTime) {
        let Some(keys) = self.by_code.get(&code) else {
            return;
        };
        let prior: Vec<(ExpectedSessionKey, KstTime)> = keys
            .iter()
            .copied()
            .filter_map(|key| match key {
                ExpectedSessionKey::Vi { market: m, triggered_at, .. } if m == market && triggered_at < new_triggered_at => {
                    let next = next_vi_start_in_keys(keys, market, triggered_at).map_or(new_triggered_at, |existing| existing.min(new_triggered_at));
                    Some((key, next))
                }
                _ => None,
            })
            .collect();
        for (key, next_start) in prior {
            if let Some(session) = self.sessions.get_mut(&key) {
                if session.active {
                    let clamped_end = session.ended_at.unwrap_or_else(|| session.started_at.plus_secs(ACTIVE_LIMIT_SECS)).min(next_start);
                    session.active = false;
                    if session.ended_at.is_none() {
                        session.ended_by_expiry = true;
                    }
                    session.ended_at = Some(clamped_end);
                } else if session.ended_by_expiry || session.ended_at.is_some_and(|end| end > next_start) {
                    let clamped_end = session.ended_at.unwrap_or_else(|| session.started_at.plus_secs(ACTIVE_LIMIT_SECS)).min(next_start);
                    session.ended_at = Some(clamped_end);
                }
                reconcile_vi_outcome(session, Some(next_start));
            }
        }
    }

    fn evict_over_limit(&mut self, now: KstTime) {
        while self.sessions.len() > MAX_SESSIONS {
            let victim = self
                .sessions
                .iter()
                .min_by_key(|(_, session)| (session.is_active_at(now), session.last_touch))
                .map(|(&key, _)| key);
            match victim {
                Some(key) => {
                    self.sessions.remove(&key);
                    if let Some(keys) = self.by_code.get_mut(&key.code()) {
                        keys.retain(|&existing| existing != key);
                        if keys.is_empty() {
                            self.by_code.remove(&key.code());
                        }
                    }
                }
                None => break,
            }
        }
    }
}

fn next_vi_start_in_keys(keys: &[ExpectedSessionKey], market: ViMarket, triggered_at: KstTime) -> Option<KstTime> {
    keys.iter()
        .filter_map(|&key| match key {
            ExpectedSessionKey::Vi { market: m, triggered_at: start, .. } if m == market && start > triggered_at => Some(start),
            _ => None,
        })
        .min()
}

fn record_early_trade(early_trades: &mut VecDeque<BoardOutcome>, outcome: BoardOutcome) {
    if early_trades.iter().any(|existing| existing.t == outcome.t) {
        return;
    }
    if early_trades.len() < MAX_EARLY_TRADES {
        early_trades.push_back(outcome);
        return;
    }
    if let Some((max_idx, max_trade)) = early_trades.iter().enumerate().max_by_key(|(_, trade)| trade.t)
        && outcome.t < max_trade.t
    {
        early_trades[max_idx] = outcome;
    }
}

fn reconcile_vi_outcome(session: &mut StoredSession, next_vi_start: Option<KstTime>) {
    let Some(ended) = session.ended_at else {
        return;
    };
    if session.outcome.is_some_and(|outcome| outcome.t < ended || next_vi_start.is_some_and(|next| outcome.t >= next)) {
        session.outcome = None;
    }
    if !session.active {
        if let Some(early) = session
            .early_trades
            .iter()
            .copied()
            .filter(|trade| trade.t >= ended && next_vi_start.is_none_or(|next| trade.t < next))
            .min_by_key(|trade| trade.t)
            && session.outcome.is_none_or(|current| early.t < current.t)
        {
            session.outcome = Some(early);
        }
        if !session.ended_by_expiry {
            session.early_trades.clear();
        }
    }
}

pub fn exchange_matches_market(exchange: Option<Exchange>, market: ViMarket) -> bool {
    matches!((exchange, market), (None, _) | (Some(Exchange::Krx), ViMarket::Krx) | (Some(Exchange::Nxt), ViMarket::Nxt))
}

pub fn push_second_bucket(points: &mut VecDeque<BoardPoint>, point: BoardPoint, max_points: usize) -> bool {
    if point.price.centi() == 0 {
        return false;
    }
    let sec = point.t.unix();
    if let Some(last) = points.back_mut() {
        let last_sec = last.t.unix();
        if sec > last_sec {
            if last.price == point.price && last.qty == point.qty {
                return false;
            }
            points.push_back(point);
            if points.len() > max_points {
                points.pop_front();
            }
            return true;
        }
        if sec == last_sec {
            if last.price == point.price && last.qty == point.qty {
                return false;
            }
            last.price = point.price;
            last.qty = point.qty;
            return true;
        }
    } else {
        points.push_back(point);
        return true;
    }

    if points.len() >= max_points && points.front().is_some_and(|front| sec < front.t.unix()) {
        return false;
    }
    let mut pos = points.len();
    while pos > 0 && points[pos - 1].t.unix() > sec {
        pos -= 1;
    }
    if pos > 0 && points[pos - 1].t.unix() == sec {
        let existing = &mut points[pos - 1];
        if existing.price == point.price && existing.qty == point.qty {
            return false;
        }
        existing.price = point.price;
        existing.qty = point.qty;
        return true;
    }
    if pos > 0 && points[pos - 1].price == point.price && points[pos - 1].qty == point.qty {
        return false;
    }
    points.insert(pos, point);
    if pos + 1 < points.len() && points[pos + 1].price == point.price && points[pos + 1].qty == point.qty {
        points.remove(pos + 1);
    }
    if points.len() > max_points {
        points.pop_front();
    }
    true
}

fn session_order(key: ExpectedSessionKey) -> u8 {
    match key {
        ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Opening, .. } => 0,
        ExpectedSessionKey::Vi { .. } => 1,
        ExpectedSessionKey::CallAuction { kind: CallAuctionKind::Closing, .. } => 2,
        ExpectedSessionKey::CallAuction { kind: CallAuctionKind::NxtAfter, .. } => 3,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use market_time::kst;

    const SAMSUNG: &str = "005930";

    fn day() -> KstDate {
        KstDate::new(2026, 11, 24).unwrap()
    }

    fn code(text: &str) -> StockCode {
        StockCode::parse(text).unwrap()
    }

    fn at(h: u32, m: u32, s: u32) -> KstTime {
        kst(day(), h, m, s)
    }

    fn price(won_val: u64) -> Price {
        Price::from_centi(won_val * 100).unwrap()
    }

    fn vi_info(active: bool, triggered: KstTime, released: Option<KstTime>) -> ViSessionInfo {
        ViSessionInfo {
            active,
            direction: Some(ViDirection::Up),
            trigger_price: Some(price(88_000)),
            base: Some(price(80_000)),
            triggered_at: Some(triggered),
            released_at: released,
        }
    }

    #[test]
    fn opening_call_auction_buckets_every_second_from_0830_to_0900_up_to_1800_points() {
        let mut board = ExpectedHistoryBoard::default();
        let start = at(8, 30, 0);
        assert!(!board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Opening, price(70_000), Volume(10), at(8, 29, 59)));
        assert!(!board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Opening, price(70_000), Volume(10), at(9, 0, 0)));

        for sec in 0..1_800i64 {
            let t = start.plus_secs(sec);
            assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Opening, price(70_000 + sec as u64), Volume(100 + sec as u64), t));
            assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Opening, price(70_000 + sec as u64), Volume(200 + sec as u64), t));
        }

        let sessions = board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(8, 59, 59));
        assert_eq!(sessions.len(), 1);
        let session = &sessions[0];
        assert!(session.active);
        assert_eq!(session.started_at, at(8, 30, 0));
        assert_eq!(session.ended_at, None);
        assert_eq!(session.points.len(), MAX_CALL_AUCTION_POINTS);
        assert_eq!(session.points[0], BoardPoint { t: at(8, 30, 0), price: price(70_000), qty: Volume(200) });
        assert_eq!(session.points[1_799], BoardPoint { t: at(8, 59, 59), price: price(71_799), qty: Volume(1_999) });

        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Nxt), price(72_000), Volume(50), at(9, 0, 0));
        assert_eq!(board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 0, 1))[0].outcome, None);
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(71_900), Volume(1_200), at(9, 0, 1));
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(72_500), Volume(300), at(9, 0, 2));
        let closed = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 0, 2))[0];
        assert!(!closed.active);
        assert_eq!(closed.ended_at, Some(at(9, 0, 0)));
        assert_eq!(closed.outcome, Some(BoardOutcome { t: at(9, 0, 1), price: price(71_900), qty: Volume(1_200) }));
    }

    #[test]
    fn multiple_vi_sessions_same_day_are_preserved_and_capped_at_300_points() {
        let mut board = ExpectedHistoryBoard::default();
        let first = at(9, 30, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, first, None), first);
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_100), Volume(100), at(9, 29, 59)));
        assert!(board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_100), Volume(100), at(9, 30, 5)));
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_100), Volume(100), at(9, 30, 6)));
        assert!(board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_200), Volume(150), at(9, 30, 4)));
        assert!(board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_300), Volume(180), at(9, 30, 10)));

        let active_sessions = board.sessions_for(code(SAMSUNG), Venue::Combined, day(), at(9, 30, 11));
        assert_eq!(active_sessions.len(), 1);
        assert_eq!(active_sessions[0].points, vec![
            BoardPoint { t: at(9, 30, 4), price: price(88_200), qty: Volume(150) },
            BoardPoint { t: at(9, 30, 5), price: price(88_100), qty: Volume(100) },
            BoardPoint { t: at(9, 30, 10), price: price(88_300), qty: Volume(180) },
        ]);

        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, first, Some(at(9, 32, 14))), at(9, 32, 14));
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_500), Volume(300), at(9, 32, 20)));
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(88_400), Volume(500), at(9, 32, 15));

        let second = at(10, 15, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, second, None), second);
        for sec in 0..(MAX_VI_POINTS as i64 + 25) {
            board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, second, price(90_000 + sec as u64 * 100), Volume(50 + sec as u64), second.plus_secs(sec));
        }

        let sessions = board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(10, 21, 0));
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].started_at, first);
        assert_eq!(sessions[0].ended_at, Some(at(9, 32, 14)));
        assert_eq!(sessions[0].points.len(), 3);
        assert_eq!(sessions[0].outcome, Some(BoardOutcome { t: at(9, 32, 15), price: price(88_400), qty: Volume(500) }));

        assert_eq!(sessions[1].started_at, second);
        assert!(sessions[1].active);
        assert_eq!(sessions[1].points.len(), MAX_VI_POINTS);
        assert_eq!(sessions[1].points[0].t, second.plus_secs(25));

        board.clear();
        assert!(board.sessions_for(code(SAMSUNG), Venue::Combined, day(), at(10, 21, 0)).is_empty());
    }

    #[test]
    fn closing_and_nxt_after_auctions_separate_by_venue() {
        let mut board = ExpectedHistoryBoard::default();
        assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Closing, price(71_000), Volume(1_000), at(15, 25, 0)));
        assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::NxtAfter, price(71_200), Volume(400), at(15, 35, 0)));

        let krx = board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(15, 36, 0));
        assert_eq!(krx.len(), 1);
        assert_eq!(krx[0].key.market(), ViMarket::Krx);
        assert!(!krx[0].active);

        let nxt = board.sessions_for(code(SAMSUNG), Venue::Nxt, day(), at(15, 36, 0));
        assert_eq!(nxt.len(), 1);
        assert_eq!(nxt[0].key.market(), ViMarket::Nxt);
        assert!(nxt[0].active);

        let combined = board.sessions_for(code(SAMSUNG), Venue::Combined, day(), at(15, 36, 0));
        assert_eq!(combined.len(), 2);
    }

    #[test]
    fn combined_trade_without_exchange_records_call_auction_and_vi_outcomes() {
        let mut board = ExpectedHistoryBoard::default();
        assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Opening, price(70_500), Volume(1_000), at(8, 55, 0)));
        board.record_trade_outcome(code(SAMSUNG), None, price(70_800), Volume(300), at(9, 0, 1));
        let opening = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 0, 2))[0];
        assert_eq!(opening.outcome, Some(BoardOutcome { t: at(9, 0, 1), price: price(70_800), qty: Volume(300) }));

        let trig = at(10, 0, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, trig, None), trig);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig, Some(at(10, 2, 10))), at(10, 2, 10));
        board.record_trade_outcome(code(SAMSUNG), None, price(88_600), Volume(250), at(10, 2, 10));
        let sessions = board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(10, 2, 12));
        assert_eq!(sessions[1].outcome, Some(BoardOutcome { t: at(10, 2, 10), price: price(88_600), qty: Volume(250) }));
    }

    #[test]
    fn vi_release_captures_same_second_early_trade_and_late_release_clears_premature_outcome() {
        let mut board = ExpectedHistoryBoard::default();
        let trig1 = at(9, 30, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, trig1, None), trig1);
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(88_400), Volume(500), at(9, 32, 14));
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig1, Some(at(9, 32, 14))), at(9, 32, 14));
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(89_100), Volume(200), at(9, 32, 15));
        let s1 = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 32, 16))[0];
        assert_eq!(s1.outcome, Some(BoardOutcome { t: at(9, 32, 14), price: price(88_400), qty: Volume(500) }));

        let trig2 = at(10, 0, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, trig2, None), trig2);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig2, None), at(10, 5, 0));
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(90_100), Volume(100), at(10, 5, 5));
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig2, Some(at(10, 6, 0))), at(10, 6, 0));
        let s2 = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(10, 6, 1))[1];
        assert_eq!(s2.ended_at, Some(at(10, 6, 0)));
        assert!(!s2.ended_by_expiry);
        assert_eq!(s2.outcome, None);
    }

    #[test]
    fn expired_call_auctions_without_trades_are_evicted_before_active_sessions() {
        let mut board = ExpectedHistoryBoard::default();
        for idx in 0..MAX_SESSIONS {
            let sym = code(&format!("{:06}", 100_000 + idx));
            board.record_call_auction_expected(sym, CallAuctionKind::Opening, price(10_000), Volume(10), at(8, 55, 0));
        }
        let active_code = code(SAMSUNG);
        board.sync_vi(active_code, ViMarket::Krx, vi_info(true, at(10, 0, 0), None), at(10, 0, 0));
        assert_eq!(board.sessions.len(), MAX_SESSIONS);
        assert_eq!(board.sessions_for(active_code, Venue::Krx, day(), at(10, 0, 1)).len(), 1);
        assert!(board.sessions_for(code("100000"), Venue::Krx, day(), at(10, 0, 1)).is_empty());
    }

    #[test]
    fn earlier_release_after_five_minute_expiry_recovers_earlier_early_trade() {
        let mut board = ExpectedHistoryBoard::default();
        let trig = at(9, 30, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, trig, None), trig);
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(88_400), Volume(500), at(9, 32, 15));
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig, None), at(9, 35, 0));
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(89_500), Volume(300), at(9, 35, 5));
        assert_eq!(board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 35, 10))[0].outcome.map(|o| o.price), Some(price(89_500)));

        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig, Some(at(9, 32, 14))), at(9, 36, 0));
        let session = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 36, 1))[0];
        assert_eq!(session.ended_at, Some(at(9, 32, 14)));
        assert!(!session.ended_by_expiry);
        assert_eq!(session.outcome, Some(BoardOutcome { t: at(9, 32, 15), price: price(88_400), qty: Volume(500) }));
    }

    #[test]
    fn subsequent_same_market_vi_caps_prior_vi_outcomes_and_clamps_expired_prior_vi() {
        let mut board = ExpectedHistoryBoard::default();
        let first = at(9, 30, 0);
        let second = at(9, 33, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, first, None), first);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, second, None), second);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, second, Some(at(9, 35, 10))), at(9, 35, 10));
        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(89_000), Volume(400), at(9, 35, 15));

        let sessions = board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 35, 20));
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].ended_at, Some(second));
        assert_eq!(sessions[0].outcome, None);
        assert_eq!(sessions[1].outcome, Some(BoardOutcome { t: at(9, 35, 15), price: price(89_000), qty: Volume(400) }));

        let mut out_of_order = ExpectedHistoryBoard::default();
        let third = at(10, 0, 0);
        let fourth = at(10, 3, 0);
        out_of_order.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, third, None), third);
        out_of_order.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, third, None), at(10, 5, 0));
        out_of_order.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(91_000), Volume(200), at(10, 5, 5));
        out_of_order.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, fourth, None), at(10, 5, 10));
        let clamped = out_of_order.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(10, 5, 15));
        assert_eq!(clamped[0].ended_at, Some(fourth));
        assert_eq!(clamped[0].outcome, None);
    }

    #[test]
    fn vi_release_preserves_first_release_trade_across_large_early_trade_burst() {
        let mut board = ExpectedHistoryBoard::default();
        let trig = at(9, 30, 0);
        let release = at(9, 32, 14);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, trig, None), trig);

        for idx in 0..40u64 {
            board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(88_400 + idx * 100), Volume(100 + idx), release);
        }
        for sec in 1..=30i64 {
            board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(95_000 + sec as u64 * 100), Volume(50), release.plus_secs(sec));
        }

        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, trig, Some(release)), release.plus_secs(31));
        let session = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), release.plus_secs(32))[0];
        assert_eq!(session.outcome, Some(BoardOutcome { t: release, price: price(88_400), qty: Volume(100) }));
    }

    #[test]
    fn closing_auction_stays_active_past_1530_until_krx_fill_or_1533_cap() {
        let tod = |h, m, s| TimeOfDay::hms(h, m, s).unwrap();
        assert_eq!(call_auction_for_expected(tod(15, 30, 0), true, false), Some(CallAuctionKind::Closing));
        assert_eq!(call_auction_for_expected(tod(15, 30, 0), true, true), Some(CallAuctionKind::NxtAfter));
        assert_eq!(call_auction_for_expected(tod(15, 32, 59), false, false), Some(CallAuctionKind::Closing));
        assert_eq!(call_auction_for_expected(tod(15, 32, 59), false, true), None);
        assert_eq!(call_auction_for_expected(tod(15, 33, 0), false, false), None);
        assert_eq!(call_auction_for_expected(tod(15, 33, 0), true, false), Some(CallAuctionKind::NxtAfter));

        let mut board = ExpectedHistoryBoard::default();
        assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Closing, price(71_000), Volume(100), at(15, 29, 55)));
        assert!(board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Closing, price(71_100), Volume(200), at(15, 30, 10)));
        let pending = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(15, 30, 10))[0];
        assert!(pending.active);
        assert_eq!(pending.ended_at, None);
        assert_eq!(pending.points.len(), 2);

        board.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(71_200), Volume(500), at(15, 30, 20));
        let closed = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(15, 30, 21))[0];
        assert!(!closed.active);
        assert_eq!(closed.ended_at, Some(at(15, 30, 20)));
        assert_eq!(closed.outcome, Some(BoardOutcome { t: at(15, 30, 20), price: price(71_200), qty: Volume(500) }));
        assert!(!board.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Closing, price(71_300), Volume(50), at(15, 30, 25)));

        let mut unfilled = ExpectedHistoryBoard::default();
        assert!(unfilled.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Closing, price(71_000), Volume(100), at(15, 32, 59)));
        assert!(!unfilled.record_call_auction_expected(code(SAMSUNG), CallAuctionKind::Closing, price(71_050), Volume(100), at(15, 33, 0)));
        let before_cap = &unfilled.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(15, 32, 59))[0];
        assert!(before_cap.active);
        assert_eq!(before_cap.ended_at, None);
        let at_cap = &unfilled.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(15, 33, 0))[0];
        assert!(!at_cap.active);
        assert_eq!(at_cap.ended_at, Some(at(15, 33, 0)));
        assert_eq!(at_cap.outcome, None);
        unfilled.record_trade_outcome(code(SAMSUNG), Some(Exchange::Krx), price(71_500), Volume(80), at(16, 0, 0));
        let after_hours = &unfilled.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(16, 0, 1))[0];
        assert!(!after_hours.active);
        assert_eq!(after_hours.ended_at, Some(at(15, 33, 0)));
        assert_eq!(after_hours.outcome, None);
    }
}
