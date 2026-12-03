//! 연결 하나의 보낼 것(backend.md §8.4). 허브가 넣고 그 연결의 쓰기 태스크가 꺼낸다.
//!
//! 버리면 안 되는 메시지는 순서대로 쌓는다(용량 MUST_CAPACITY, 차면 연결을 닫는다). `bar`는 구독마다 가장 새 것 하나만 둔다.
//! 구독 하나에 대해 브라우저가 받는 `seq`는 늘어나기만 한다: 버리면 안 되는 메시지를 넣을 때 그 구독의 대기 중 `bar`를 버리고,
//! 꺼낼 때는 쌓인 메시지를 먼저, 대기 중 `bar`를 나중에 한 번에 꺼낸다.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

use super::SubId;
use crate::api::{Bar, FeedBook, FeedTrade, OfiSnapshot, Quote, ServerMessage, Venue, ViMarket, ViState};

pub const MUST_CAPACITY: usize = 256;
pub const PENDING_TRADES_CAPACITY: usize = 4096;
pub const WHALE_PENDING_CAPACITY: usize = 128;

/// 버리면 안 되는 메시지가 MUST_CAPACITY만큼 밀렸거나 연결이 이미 닫혔다. 연결을 닫는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Closed;

#[derive(Default)]
pub struct Outbox {
    state: Mutex<State>,
    wake: Notify,
}

#[derive(Default)]
struct State {
    must: VecDeque<ServerMessage>,
    bars: BTreeMap<String, (u64, Bar)>,
    quotes: BTreeMap<String, Quote>,
    quote_venue: Venue,
    trades: BTreeMap<String, Vec<FeedTrade>>,
    pending_trades: usize,
    trade_seq: BTreeMap<String, u64>,
    books: BTreeMap<String, FeedBook>,
    ofis: BTreeMap<String, OfiSnapshot>,
    vi: BTreeMap<(String, ViMarket), ViState>,
    whale_snapshot: Option<ServerMessage>,
    whale_ticks: VecDeque<ServerMessage>,
    closed: bool,
}

/// 쓰기 태스크가 한 번에 꺼낸 것. 이 순서대로 보낸다.
#[derive(Debug, PartialEq)]
pub struct Batch {
    pub messages: Vec<ServerMessage>,
    pub closed: bool,
}

impl Outbox {
    pub fn new() -> Arc<Self> {
        Arc::new(Outbox::default())
    }

    pub fn push(&self, msg: ServerMessage) -> Result<(), Closed> {
        let mut s = self.state.lock().expect("outbox 잠금");
        if s.closed || s.must.len() >= MUST_CAPACITY {
            s.closed = true;
            drop(s);
            self.wake.notify_one();
            return Err(Closed);
        }
        if let Some(sub) = sub_of(&msg) {
            s.bars.remove(sub);
        }
        if matches!(msg, ServerMessage::ViSnapshot { .. }) {
            s.vi.clear();
        }
        s.must.push_back(msg);
        drop(s);
        self.wake.notify_one();
        Ok(())
    }

    /// 그 구독의 대기 중 `bar`를 덮어쓴다. 100ms마다 나간다.
    pub fn set_bar(&self, sub: &SubId, seq: u64, bar: Bar) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if !s.closed {
            s.bars.insert(sub.0.clone(), (seq, bar));
        }
    }

    /// 그 종목의 대기 중 현재가를 덮어쓴다. `bar`와 같은 100ms 묶음으로 나간다.
    pub fn set_quote(&self, quote: Quote) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if !s.closed {
            s.quotes.insert(quote.symbol.0.clone(), quote);
        }
    }

    pub fn set_quote_venue(&self, venue: Venue) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if s.quote_venue != venue {
            s.quote_venue = venue;
            s.quotes.clear();
        }
    }

    pub fn add_trade(&self, sub: &SubId, trade: FeedTrade) -> Result<(), Closed> {
        let mut s = self.state.lock().expect("outbox 잠금");
        if s.closed || s.pending_trades >= PENDING_TRADES_CAPACITY {
            s.closed = true;
            drop(s);
            self.wake.notify_one();
            return Err(Closed);
        }
        s.pending_trades += 1;
        s.trades.entry(sub.0.clone()).or_default().push(trade);
        Ok(())
    }

    pub fn set_book(&self, sub: &SubId, book: FeedBook) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if !s.closed {
            s.books.insert(sub.0.clone(), book);
        }
    }

    pub fn set_ofi(&self, sub: &SubId, ofi: OfiSnapshot) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if !s.closed {
            s.ofis.insert(sub.0.clone(), ofi);
        }
    }

    pub fn set_vi(&self, state: ViState) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if !s.closed {
            s.vi.insert((state.symbol.0.clone(), state.market), state);
        }
    }

    pub fn set_whale_snapshot(&self, snapshot: ServerMessage) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if s.closed {
            return;
        }
        s.whale_ticks.clear();
        s.whale_snapshot = Some(snapshot);
        drop(s);
        self.wake.notify_one();
    }

    pub fn push_whale_tick(&self, tick: ServerMessage) -> bool {
        let mut s = self.state.lock().expect("outbox 잠금");
        if s.closed {
            return true;
        }
        if s.whale_ticks.len() >= WHALE_PENDING_CAPACITY {
            s.whale_ticks.clear();
            return false;
        }
        s.whale_ticks.push_back(tick);
        drop(s);
        self.wake.notify_one();
        true
    }

    pub fn clear_whales(&self) {
        let mut s = self.state.lock().expect("outbox 잠금");
        s.whale_snapshot = None;
        s.whale_ticks.clear();
    }

    pub fn forget_feed(&self, sub: &SubId) {
        let mut s = self.state.lock().expect("outbox 잠금");
        if let Some(dropped) = s.trades.remove(&sub.0) {
            s.pending_trades -= dropped.len();
        }
        s.books.remove(&sub.0);
        s.ofis.remove(&sub.0);
        s.trade_seq.remove(&sub.0);
    }

    pub fn close(&self) {
        self.state.lock().expect("outbox 잠금").closed = true;
        self.wake.notify_one();
    }

    /// `with_bars`가 false면 쌓인 메시지만 꺼낸다(곧바로 보낼 때). true면 대기 중 `bar`까지(100ms 타이머).
    pub fn take(&self, with_bars: bool) -> Batch {
        let mut s = self.state.lock().expect("outbox 잠금");
        let mut messages: Vec<ServerMessage> = s.must.drain(..).collect();
        if let Some(snapshot) = s.whale_snapshot.take() {
            messages.push(snapshot);
        }
        messages.extend(s.whale_ticks.drain(..));
        if with_bars {
            let trades = std::mem::take(&mut s.trades);
            s.pending_trades = 0;
            for (sub, trades) in trades {
                let seq = s.trade_seq.entry(sub.clone()).or_default();
                *seq += 1;
                messages.push(ServerMessage::FeedTrades { sub, seq: *seq, trades });
            }
            messages.extend(std::mem::take(&mut s.books).into_iter().map(|(sub, book)| ServerMessage::FeedBook { sub, book }));
            messages.extend(std::mem::take(&mut s.ofis).into_iter().map(|(sub, ofi)| ServerMessage::FeedOfi { sub, ofi }));
            messages.extend(std::mem::take(&mut s.bars).into_iter().map(|(sub, (seq, bar))| ServerMessage::Bar { sub, seq, bar }));
            if !s.quotes.is_empty() {
                messages.push(ServerMessage::Quotes { venue: s.quote_venue, quotes: std::mem::take(&mut s.quotes).into_values().collect() });
            }
            messages.extend(std::mem::take(&mut s.vi).into_values().map(|state| ServerMessage::ViUpdate { state }));
        }
        Batch { messages, closed: s.closed }
    }

    /// push나 close가 있을 때까지 기다린다.
    pub async fn notified(&self) {
        self.wake.notified().await;
    }
}

fn sub_of(msg: &ServerMessage) -> Option<&str> {
    match msg {
        ServerMessage::Subscribed { sub, .. }
        | ServerMessage::SubError { sub, .. }
        | ServerMessage::Bar { sub, .. }
        | ServerMessage::Confirmed { sub, .. }
        | ServerMessage::Reload { sub, .. } => Some(sub),
        ServerMessage::FeedSubscribed { .. }
        | ServerMessage::FeedTrades { .. }
        | ServerMessage::FeedBook { .. }
        | ServerMessage::FeedAfterHours { .. }
        | ServerMessage::FeedProgram { .. }
        | ServerMessage::FeedBrokers { .. }
        | ServerMessage::FeedMicro { .. }
        | ServerMessage::FeedFreshWall { .. }
        | ServerMessage::FeedOfi { .. }
        | ServerMessage::FeedLink { .. }
        | ServerMessage::CollectorDaemon { .. } | ServerMessage::Hello { .. } | ServerMessage::Status { .. } | ServerMessage::Quotes { .. } | ServerMessage::WatchLimited { .. } | ServerMessage::KiwoomLink { .. } | ServerMessage::MarketSource { .. } | ServerMessage::Account { .. } | ServerMessage::SetupChanged { .. } | ServerMessage::TradingAccountChanged { .. } | ServerMessage::ViSnapshot { .. } | ServerMessage::ViUpdate { .. } | ServerMessage::ViExpectedSnapshot { .. } | ServerMessage::WhaleSnapshot { .. } | ServerMessage::WhaleTick { .. } | ServerMessage::AutoOrderUpdated { .. } | ServerMessage::AutoOrderTriggered { .. } | ServerMessage::AutoOrderRemoved { .. } | ServerMessage::AutoOrderMasterChanged { .. } | ServerMessage::AccumulateChanged | ServerMessage::AccumulateRunRecorded { .. } => None,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::api::{ReloadReason, UnixSeconds};

    fn bar(c: f64) -> Bar {
        Bar { t: UnixSeconds(0), o: c, h: c, l: c, c, v: 1 }
    }

    fn seq_of(m: &ServerMessage) -> Option<(&str, u64)> {
        match m {
            ServerMessage::Subscribed { sub, seq, .. }
            | ServerMessage::Bar { sub, seq, .. }
            | ServerMessage::Confirmed { sub, seq, .. }
            | ServerMessage::Reload { sub, seq, .. } => Some((sub, *seq)),
            _ => None,
        }
    }

    #[test]
    fn seq_only_increases_per_sub_under_any_interleaving() {
        let subs = ["a", "b", "c"];
        for round in 0..200u64 {
            let mut rng = round.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            let mut next = move || {
                rng = rng.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                rng >> 33
            };
            let out = Outbox::new();
            let mut seq: HashMap<&str, u64> = HashMap::new();
            let mut must_sent = 0;
            let mut received = Vec::new();
            for _ in 0..300 {
                let sub = subs[next() as usize % subs.len()];
                let s = seq.entry(sub).or_default();
                match next() % 7 {
                    0..=3 => {
                        *s += 1;
                        out.set_bar(&SubId(sub.into()), *s, bar(*s as f64));
                    }
                    4 => {
                        *s += 1;
                        out.push(ServerMessage::Confirmed { sub: sub.into(), seq: *s, bar: bar(0.0) }).unwrap();
                        must_sent += 1;
                    }
                    5 => {
                        *s += 1;
                        out.push(ServerMessage::Reload { sub: sub.into(), seq: *s, reason: ReloadReason::Replaced, from: None }).unwrap();
                        must_sent += 1;
                    }
                    _ => received.extend(out.take(next() % 2 == 0).messages),
                }
            }
            received.extend(out.take(true).messages);
            let mut last: HashMap<String, u64> = HashMap::new();
            for m in &received {
                let (sub, s) = seq_of(m).unwrap();
                let prev = last.insert(sub.to_owned(), s);
                assert!(prev.is_none_or(|p| p < s), "round {round}: {sub}의 seq {prev:?} 다음에 {s}");
            }
            let must_got = received.iter().filter(|m| !matches!(m, ServerMessage::Bar { .. })).count();
            assert_eq!(must_got, must_sent, "round {round}: 버리면 안 되는 메시지는 모두 간다");
            for (sub, s) in &seq {
                let newest_bar_or_must = received.iter().rev().find_map(|m| seq_of(m).filter(|(x, _)| x == sub)).map(|(_, s)| s);
                assert_eq!(newest_bar_or_must, Some(*s), "round {round}: {sub}의 마지막 상태가 간다");
            }
        }
    }

    #[test]
    fn bars_keep_only_the_newest_per_sub_and_wait_for_the_tick() {
        let out = Outbox::new();
        let a = SubId("a".into());
        out.set_bar(&a, 1, bar(1.0));
        out.set_bar(&a, 2, bar(2.0));
        assert_eq!(out.take(false).messages, vec![], "곧바로 보내는 꺼내기에는 bar가 없다");
        assert_eq!(out.take(true).messages, vec![ServerMessage::Bar { sub: "a".into(), seq: 2, bar: bar(2.0) }]);
        assert_eq!(out.take(true).messages, vec![], "보낸 bar는 다시 가지 않는다");
    }

    #[test]
    fn quotes_keep_the_newest_per_symbol_and_go_with_the_bars_in_one_message() {
        let out = Outbox::new();
        let quote = |code: &str, price: f64| Quote {
            symbol: crate::api::SymbolCode(code.into()),
            price,
            change: 0.0,
            change_rate: 0.0,
            volume: 1,
            t: UnixSeconds(0),
            source: crate::api::QuoteSource::Realtime,
            venue: Some(Venue::Combined),
            traded_million_won: None,
        };
        out.set_quote(quote("005930", 1.0));
        out.set_quote(quote("000660", 5.0));
        out.set_quote(quote("005930", 2.0));
        out.set_bar(&SubId("a".into()), 1, bar(2.0));
        assert_eq!(out.take(false).messages, vec![], "곧바로 보내는 꺼내기에는 현재가가 없다");
        assert_eq!(
            out.take(true).messages,
            vec![
                ServerMessage::Bar { sub: "a".into(), seq: 1, bar: bar(2.0) },
                ServerMessage::Quotes { venue: Venue::Combined, quotes: vec![quote("000660", 5.0), quote("005930", 2.0)] },
            ]
        );
        assert_eq!(out.take(true).messages, vec![]);
    }

    #[test]
    fn changing_the_quote_venue_drops_pending_quotes_and_tags_the_next_message() {
        let out = Outbox::new();
        let quote = |price: f64| Quote {
            symbol: crate::api::SymbolCode("005930".into()),
            price,
            change: 0.0,
            change_rate: 0.0,
            volume: 1,
            t: UnixSeconds(0),
            source: crate::api::QuoteSource::Realtime,
            venue: Some(Venue::Combined),
            traded_million_won: None,
        };
        out.set_quote(quote(1.0));
        out.set_quote_venue(Venue::Combined);
        assert_eq!(out.take(true).messages, vec![ServerMessage::Quotes { venue: Venue::Combined, quotes: vec![quote(1.0)] }], "같은 거래소면 버리지 않는다");
        out.set_quote(quote(2.0));
        out.set_quote_venue(Venue::Krx);
        assert_eq!(out.take(true).messages, vec![], "옛 거래소 기준 현재가는 나가지 않는다");
        out.set_quote(quote(3.0));
        assert_eq!(out.take(true).messages, vec![ServerMessage::Quotes { venue: Venue::Krx, quotes: vec![quote(3.0)] }]);
    }

    #[test]
    fn a_full_must_queue_closes_the_connection() {
        let out = Outbox::new();
        for i in 0..MUST_CAPACITY {
            out.push(ServerMessage::Confirmed { sub: "a".into(), seq: i as u64, bar: bar(0.0) }).unwrap();
        }
        assert_eq!(out.push(ServerMessage::Confirmed { sub: "a".into(), seq: 999, bar: bar(0.0) }), Err(Closed));
        assert!(out.take(true).closed);
        assert_eq!(out.push(ServerMessage::Status { status: crate::api::ConnectionStatus { realtime: crate::api::RealtimeState::Live, since: UnixSeconds(0), backfilling: false } }), Err(Closed));
    }

    #[test]
    fn vi_updates_keep_the_newest_per_symbol_and_a_snapshot_replaces_the_pending_ones() {
        let out = Outbox::new();
        let state = |code: &str, active: bool| ViState { symbol: crate::api::SymbolCode(code.into()), market: ViMarket::Krx, active, direction: None, trigger_price: None, base: None, triggered_at: None, released_at: None };
        for round in 0..MUST_CAPACITY * 2 {
            out.set_vi(state("005930", round % 2 == 0));
        }
        out.set_vi(state("000660", true));
        assert_eq!(out.take(false).messages, vec![], "묶음을 기다린다");
        assert_eq!(out.take(true).messages, vec![ServerMessage::ViUpdate { state: state("000660", true) }, ServerMessage::ViUpdate { state: state("005930", false) }]);
        out.set_vi(state("005930", true));
        out.push(ServerMessage::ViSnapshot { states: vec![] }).unwrap();
        out.set_vi(state("000660", false));
        assert_eq!(out.take(true).messages, vec![ServerMessage::ViSnapshot { states: vec![] }, ServerMessage::ViUpdate { state: state("000660", false) }]);
    }

    fn feed_trade() -> FeedTrade {
        FeedTrade { t: crate::api::UnixSeconds(0), price: 1.0, qty: 1, venue: None, strength: None, same_time_ratio: None }
    }

    #[test]
    fn feed_trades_wait_for_the_tick_and_count_their_batches_per_sub() {
        let out = Outbox::new();
        let sub = SubId("f".into());
        out.add_trade(&sub, feed_trade()).unwrap();
        assert!(out.take(false).messages.is_empty());
        out.add_trade(&sub, feed_trade()).unwrap();
        let batch = out.take(true).messages;
        let [ServerMessage::FeedTrades { seq: 1, trades, .. }] = batch.as_slice() else { panic!() };
        assert_eq!(trades.len(), 2);
        out.add_trade(&sub, feed_trade()).unwrap();
        assert!(matches!(out.take(true).messages.as_slice(), [ServerMessage::FeedTrades { seq: 2, .. }]));
        out.forget_feed(&sub);
        out.add_trade(&sub, feed_trade()).unwrap();
        assert!(matches!(out.take(true).messages.as_slice(), [ServerMessage::FeedTrades { seq: 1, .. }]), "해지하면 번호를 다시 센다");
    }

    #[test]
    fn pending_feed_trades_past_the_capacity_close_the_connection() {
        let out = Outbox::new();
        let sub = SubId("f".into());
        for _ in 0..PENDING_TRADES_CAPACITY {
            out.add_trade(&sub, feed_trade()).unwrap();
        }
        assert_eq!(out.add_trade(&sub, feed_trade()), Err(Closed));
        assert!(out.take(true).closed);
    }

    #[test]
    fn whale_lane_overflow_coalesces_to_snapshot_without_closing_or_blocking_must() {
        let out = Outbox::new();
        let sample_tick = |id: u64| ServerMessage::WhaleTick {
            event: crate::api::WhaleEvent {
                id,
                at: UnixSeconds(1_764_205_200 + id as i64),
                symbol: crate::api::SymbolCode("005930".into()),
                side: crate::api::WhaleSide::Buy,
                price: 75_000.0,
                quantity: 1_000,
                amount_won: 75_000_000,
            },
            summary: crate::api::WhaleStockSummary {
                symbol: crate::api::SymbolCode("005930".into()),
                buy_count: id as u32,
                sell_count: 0,
                buy_won: 75_000_000 * id as i64,
                sell_won: 0,
                net_won: 75_000_000 * id as i64,
                max_buy_won: 75_000_000,
                max_sell_won: 0,
                last_price: 75_000.0,
                last_at: UnixSeconds(1_764_205_200 + id as i64),
            },
            watched_count: 100,
        };
        for id in 0..WHALE_PENDING_CAPACITY as u64 {
            assert!(out.push_whale_tick(sample_tick(id)));
        }
        assert!(!out.push_whale_tick(sample_tick(999)));
        out.set_whale_snapshot(ServerMessage::WhaleSnapshot { events: vec![], summaries: vec![], watched_count: 100 });
        out.push(ServerMessage::Confirmed { sub: "a".into(), seq: 1, bar: bar(1.0) }).unwrap();
        let batch = out.take(false);
        assert!(!batch.closed);
        assert_eq!(batch.messages.len(), 2);
        assert!(matches!(batch.messages[0], ServerMessage::Confirmed { .. }));
        assert!(matches!(batch.messages[1], ServerMessage::WhaleSnapshot { .. }));
    }
}
