use std::collections::{HashMap, VecDeque};

use domain::{KstDate, KstTime, Price, StockCode, TimeOfDay, Venue, Volume};

use crate::api::{self, UnixSeconds};
use crate::market::vi::{ACTIVE_LIMIT_SECS, ViSessionInfo, markets_for_venue};
use crate::market_source::stream::Exchange;
use crate::market_source::vi::{ViDirection, ViMarket};

pub const MAX_CALL_AUCTION_POINTS: usize = 1_800;
pub const MAX_VI_POINTS: usize = 300;
const MAX_SESSIONS: usize = 2_000;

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
pub const NXT_AFTER_START: TimeOfDay = clock(15, 30);
pub const NXT_AFTER_END: TimeOfDay = clock(15, 40);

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

pub fn call_auction_for_expected(time: TimeOfDay, from: Exchange, nxt_enabled: bool) -> Option<CallAuctionKind> {
    if CallAuctionKind::Opening.contains(time) {
        return Some(CallAuctionKind::Opening);
    }
    if CallAuctionKind::Closing.contains(time) {
        return Some(CallAuctionKind::Closing);
    }
    if CallAuctionKind::NxtAfter.contains(time) && nxt_enabled && from == Exchange::Nxt {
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
    active: bool,
    outcome: Option<BoardOutcome>,
    points: VecDeque<BoardPoint>,
    last_touch: u64,
}

impl StoredSession {
    fn snapshot(&self, now: KstTime) -> BoardSession {
        let (active, ended_at) = match self.key {
            ExpectedSessionKey::CallAuction { day, kind, .. } => {
                let (_, end_tod) = kind.window();
                let window_end = KstTime::from_kst_civil(day, end_tod);
                if now >= window_end {
                    (false, self.ended_at.or(Some(window_end)))
                } else {
                    (true, self.ended_at)
                }
            }
            ExpectedSessionKey::Vi { .. } => (self.active, self.ended_at),
        };
        BoardSession {
            key: self.key,
            vi: self.vi,
            started_at: self.started_at,
            ended_at,
            active,
            outcome: self.outcome,
            points: self.points.iter().copied().collect(),
        }
    }
}

#[derive(Debug, Default)]
pub struct ExpectedHistoryBoard {
    sessions: HashMap<ExpectedSessionKey, StoredSession>,
    touch_seq: u64,
}

impl ExpectedHistoryBoard {
    pub fn sync_vi(&mut self, code: StockCode, market: ViMarket, info: ViSessionInfo) {
        let Some(triggered_at) = info.triggered_at else {
            return;
        };
        let key = ExpectedSessionKey::Vi { code, market, triggered_at };
        let touch = self.next_touch();
        let expired_end = (!info.active).then(|| triggered_at.plus_secs(ACTIVE_LIMIT_SECS));
        let ended_at = info.released_at.or(expired_end);
        match self.sessions.get_mut(&key) {
            Some(session) => {
                let prev = session.vi;
                session.vi = Some(BoardViMeta {
                    direction: info.direction.or_else(|| prev.and_then(|meta| meta.direction)),
                    trigger_price: info.trigger_price.or_else(|| prev.and_then(|meta| meta.trigger_price)),
                    base: info.base.or_else(|| prev.and_then(|meta| meta.base)),
                });
                session.active = info.active;
                if let Some(ended) = ended_at {
                    session.ended_at = Some(ended);
                }
                session.last_touch = touch;
            }
            None => {
                self.sessions.insert(
                    key,
                    StoredSession {
                        key,
                        vi: Some(BoardViMeta {
                            direction: info.direction,
                            trigger_price: info.trigger_price,
                            base: info.base,
                        }),
                        started_at: triggered_at,
                        ended_at,
                        active: info.active,
                        outcome: None,
                        points: VecDeque::new(),
                        last_touch: touch,
                    },
                );
                self.evict_over_limit();
            }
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
        if price.centi() == 0 || !kind.contains(at.kst_time_of_day()) {
            return false;
        }
        let day = at.kst_date();
        let market = kind.market();
        let (start_tod, _) = kind.window();
        let key = ExpectedSessionKey::CallAuction { code, market, day, kind };
        let touch = self.next_touch();
        let session = self.sessions.entry(key).or_insert_with(|| StoredSession {
            key,
            vi: None,
            started_at: KstTime::from_kst_civil(day, start_tod),
            ended_at: None,
            active: true,
            outcome: None,
            points: VecDeque::new(),
            last_touch: touch,
        });
        let inserted = push_second_bucket(&mut session.points, BoardPoint { t: at, price, qty }, key.max_points());
        if inserted {
            session.last_touch = touch;
        }
        self.evict_over_limit();
        inserted
    }

    pub fn record_trade_outcome(&mut self, code: StockCode, exchange: Exchange, price: Price, qty: Volume, at: KstTime) {
        if price.centi() == 0 {
            return;
        }
        let market = match exchange {
            Exchange::Krx => ViMarket::Krx,
            Exchange::Nxt => ViMarket::Nxt,
        };
        let day = at.kst_date();
        let outcome = BoardOutcome { t: at, price, qty };
        for session in self.sessions.values_mut() {
            if session.key.code() != code || session.key.market() != market || session.key.day() != day || session.outcome.is_some() {
                continue;
            }
            match session.key {
                ExpectedSessionKey::CallAuction { kind, .. } => {
                    let (_, end_tod) = kind.window();
                    let window_end = KstTime::from_kst_civil(day, end_tod);
                    if at >= window_end {
                        session.active = false;
                        session.ended_at = Some(window_end);
                        session.outcome = Some(outcome);
                    }
                }
                ExpectedSessionKey::Vi { .. } => {
                    if !session.active
                        && let Some(ended_at) = session.ended_at
                        && at >= ended_at
                    {
                        session.outcome = Some(outcome);
                    }
                }
            }
        }
    }

    pub fn sessions_for(&self, code: StockCode, venue: Venue, day: KstDate, now: KstTime) -> Vec<BoardSession> {
        let markets = markets_for_venue(venue);
        let mut sessions: Vec<BoardSession> = self
            .sessions
            .values()
            .filter(|session| session.key.code() == code && session.key.day() == day && markets.contains(&session.key.market()))
            .map(|session| session.snapshot(now))
            .collect();
        sessions.sort_by_key(|session| (session.started_at, session.key.market(), session_order(session.key)));
        sessions
    }

    pub fn active_vi_snapshots(&self, code: StockCode, venue: Venue) -> Vec<(ViMarket, Option<UnixSeconds>, Vec<api::ViExpectedPoint>)> {
        let mut out = Vec::new();
        for &market in markets_for_venue(venue) {
            let best = self
                .sessions
                .values()
                .filter(|session| matches!(session.key, ExpectedSessionKey::Vi { code: c, market: m, .. } if c == code && m == market) && session.active && !session.points.is_empty())
                .max_by_key(|session| session.started_at);
            let Some(session) = best else {
                continue;
            };
            let points = session
                .points
                .iter()
                .map(|point| api::ViExpectedPoint { t: UnixSeconds(point.t.unix()), price: won(point.price), qty: point.qty.0 })
                .collect();
            out.push((market, Some(UnixSeconds(session.started_at.unix())), points));
        }
        out
    }

    pub fn clear(&mut self) {
        self.sessions.clear();
        self.touch_seq = 0;
    }

    fn next_touch(&mut self) -> u64 {
        self.touch_seq += 1;
        self.touch_seq
    }

    fn evict_over_limit(&mut self) {
        while self.sessions.len() > MAX_SESSIONS {
            let victim = self
                .sessions
                .iter()
                .min_by_key(|(_, session)| (session.active, session.last_touch))
                .map(|(&key, _)| key);
            match victim {
                Some(key) => {
                    self.sessions.remove(&key);
                }
                None => break,
            }
        }
    }
}

pub fn push_second_bucket(points: &mut VecDeque<BoardPoint>, point: BoardPoint, max_points: usize) -> bool {
    if point.price.centi() == 0 {
        return false;
    }
    if let Some(last) = points.back_mut() {
        let sec = point.t.unix();
        let last_sec = last.t.unix();
        if sec < last_sec {
            return false;
        }
        if sec == last_sec {
            if last.price == point.price && last.qty == point.qty {
                return false;
            }
            last.price = point.price;
            last.qty = point.qty;
            return true;
        }
        if last.price == point.price && last.qty == point.qty {
            return false;
        }
    }
    points.push_back(point);
    if points.len() > max_points {
        points.pop_front();
    }
    true
}

fn won(price: Price) -> f64 {
    price.centi() as f64 / 100.0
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
    use crate::clock::kst;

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

    fn price(won: u64) -> Price {
        Price::from_centi(won * 100).unwrap()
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

        board.record_trade_outcome(code(SAMSUNG), Exchange::Nxt, price(72_000), Volume(50), at(9, 0, 0));
        assert_eq!(board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 0, 1))[0].outcome, None);
        board.record_trade_outcome(code(SAMSUNG), Exchange::Krx, price(71_900), Volume(1_200), at(9, 0, 1));
        board.record_trade_outcome(code(SAMSUNG), Exchange::Krx, price(72_500), Volume(300), at(9, 0, 2));
        let closed = &board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(9, 0, 2))[0];
        assert!(!closed.active);
        assert_eq!(closed.ended_at, Some(at(9, 0, 0)));
        assert_eq!(closed.outcome, Some(BoardOutcome { t: at(9, 0, 1), price: price(71_900), qty: Volume(1_200) }));
    }

    #[test]
    fn multiple_vi_sessions_same_day_are_preserved_and_capped_at_300_points() {
        let mut board = ExpectedHistoryBoard::default();
        let first = at(9, 30, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, first, None));
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_100), Volume(100), at(9, 29, 59)));
        assert!(board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_100), Volume(100), at(9, 30, 5)));
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_100), Volume(100), at(9, 30, 6)));
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_200), Volume(150), at(9, 30, 4)));
        assert!(board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_200), Volume(150), at(9, 30, 10)));

        let snaps = board.active_vi_snapshots(code(SAMSUNG), Venue::Combined);
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].2.len(), 2);

        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(false, first, Some(at(9, 32, 14))));
        assert!(board.active_vi_snapshots(code(SAMSUNG), Venue::Krx).is_empty());
        assert!(!board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, first, price(88_500), Volume(300), at(9, 32, 20)));
        board.record_trade_outcome(code(SAMSUNG), Exchange::Krx, price(88_400), Volume(500), at(9, 32, 15));

        let second = at(10, 15, 0);
        board.sync_vi(code(SAMSUNG), ViMarket::Krx, vi_info(true, second, None));
        for sec in 0..(MAX_VI_POINTS as i64 + 25) {
            board.record_vi_expected(code(SAMSUNG), ViMarket::Krx, second, price(90_000 + sec as u64 * 100), Volume(50 + sec as u64), second.plus_secs(sec));
        }

        let sessions = board.sessions_for(code(SAMSUNG), Venue::Krx, day(), at(10, 21, 0));
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].started_at, first);
        assert_eq!(sessions[0].ended_at, Some(at(9, 32, 14)));
        assert_eq!(sessions[0].points.len(), 2);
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
}
