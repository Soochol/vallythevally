use std::collections::{HashMap, VecDeque};

use domain::{KstTime, StockCode, Symbol};

use browser_contract::{ServerMessage, SymbolCode, UnixSeconds, WhaleEvent, WhaleSide, WhaleStockSummary, WhaleTier};
use crate::market_source::stream::{Exchange, RealTick, TradeSide};
use shared_data::{KeyedWhaleRecord, WHALE_MIN_AMOUNT_WON, WhaleLogRecord, WhaleLogSide, WhaleLogVenue};

pub const WHALE_RECORD_MIN_WON: i64 = WHALE_MIN_AMOUNT_WON;
pub const WHALE_TIER_MIN_WON: [u32; 5] = [30_000_000, 50_000_000, 100_000_000, 300_000_000, 500_000_000];
pub const WHALE_MAX_EVENTS: usize = 2_000;
pub const WHALE_BOARD_MAX_EVENTS: usize = 250_000;
pub const WHALE_SNAPSHOT_RECENT_CAP: usize = 1_000;
pub const WHALE_SNAPSHOT_LARGE_MIN_WON: i64 = 100_000_000;
pub const WHALE_SNAPSHOT_LARGE_CAP: usize = 1_000;
pub const WHALE_DEDUP_WINDOW_MS: i64 = 5_000;
const WHALE_DEDUP_MAX_SLOTS: usize = 65_536;
const COLLECTOR_TICK_BROADCAST_LIMIT: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct LocalWhaleApplied {
    pub event: WhaleEvent,
    pub summary: WhaleStockSummary,
    pub record: WhaleLogRecord,
}

#[derive(Debug, Clone, PartialEq)]
pub enum CollectorApply {
    Snapshot,
    Ticks(Vec<(WhaleEvent, WhaleStockSummary)>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct WhaleFingerprint {
    code: StockCode,
    sec: u32,
    side: WhaleSide,
    price_won: i64,
    qty: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SourceOrigin {
    Local,
    Collector { key: String, generation: u64 },
}

#[derive(Debug, Clone)]
struct TradeSlot {
    id: u64,
    at_ms: i64,
    origins: Vec<SourceOrigin>,
}

#[derive(Debug, Default)]
struct WhaleDeduper {
    next_slot_id: u64,
    queue: VecDeque<(u64, WhaleFingerprint)>,
    by_fingerprint: HashMap<WhaleFingerprint, Vec<TradeSlot>>,
}

impl WhaleDeduper {
    fn clear(&mut self) {
        self.next_slot_id = 0;
        self.queue.clear();
        self.by_fingerprint.clear();
    }

    fn evict_if_full(&mut self) {
        while self.queue.len() >= WHALE_DEDUP_MAX_SLOTS {
            let Some((slot_id, fingerprint)) = self.queue.pop_front() else {
                break;
            };
            if let Some(slots) = self.by_fingerprint.get_mut(&fingerprint) {
                if let Some(pos) = slots.iter().position(|slot| slot.id == slot_id) {
                    slots.swap_remove(pos);
                }
                if slots.is_empty() {
                    self.by_fingerprint.remove(&fingerprint);
                }
            }
        }
    }

    fn is_duplicate_and_record(&mut self, fingerprint: WhaleFingerprint, origin: SourceOrigin, at_ms: i64) -> bool {
        if let Some(slots) = self.by_fingerprint.get_mut(&fingerprint)
            && let Some((pos, _)) = slots
                .iter()
                .enumerate()
                .filter(|(_, slot)| at_ms.abs_diff(slot.at_ms) <= WHALE_DEDUP_WINDOW_MS as u64 && !slot.origins.contains(&origin))
                .min_by_key(|(_, slot)| at_ms.abs_diff(slot.at_ms))
        {
            slots[pos].origins.push(origin);
            return true;
        }
        self.evict_if_full();
        self.next_slot_id = self.next_slot_id.wrapping_add(1);
        let id = self.next_slot_id;
        self.by_fingerprint.entry(fingerprint).or_default().push(TradeSlot {
            id,
            at_ms,
            origins: vec![origin],
        });
        self.queue.push_back((id, fingerprint));
        false
    }
}

fn add_to_tiers(tiers: &mut Vec<WhaleTier>, side: WhaleSide, amount_won: i64, at: UnixSeconds) {
    for (index, min_won) in WHALE_TIER_MIN_WON.into_iter().enumerate() {
        if amount_won < i64::from(min_won) {
            break;
        }
        if tiers.len() == index {
            tiers.push(WhaleTier { min_won, buy_count: 0, sell_count: 0, buy_won: 0, sell_won: 0, last_at: at });
        }
        let tier = &mut tiers[index];
        match side {
            WhaleSide::Buy => {
                tier.buy_count += 1;
                tier.buy_won = tier.buy_won.saturating_add(amount_won);
            }
            WhaleSide::Sell => {
                tier.sell_count += 1;
                tier.sell_won = tier.sell_won.saturating_add(amount_won);
            }
        }
        if at > tier.last_at {
            tier.last_at = at;
        }
    }
}

#[derive(Debug, Default)]
pub struct WhaleBoard {
    next_id: u64,
    next_local_seq: u64,
    collector_active: bool,
    has_collector_events: bool,
    events: VecDeque<WhaleEvent>,
    summaries: HashMap<StockCode, WhaleStockSummary>,
    deduper: WhaleDeduper,
    local_records: Vec<WhaleLogRecord>,
}

impl WhaleBoard {
    pub fn is_collector_active(&self) -> bool {
        self.collector_active
    }

    pub fn set_collector_active(&mut self, active: bool) -> bool {
        if self.collector_active == active {
            return false;
        }
        self.collector_active = active;
        true
    }

    pub fn stock_count(&self) -> usize {
        self.summaries.len()
    }

    pub fn event_count(&self) -> usize {
        self.events.len()
    }

    pub fn on_trade(&mut self, tick: &RealTick, at: KstTime) -> Option<(WhaleEvent, WhaleStockSummary)> {
        self.on_local_trade(tick, at).map(|applied| (applied.event, applied.summary))
    }

    pub fn on_local_trade(&mut self, tick: &RealTick, at: KstTime) -> Option<LocalWhaleApplied> {
        if self.collector_active {
            return None;
        }
        let Symbol::Stock(code) = tick.symbol else {
            return None;
        };
        let (side, log_side) = match tick.side {
            Some(TradeSide::Buy) => (WhaleSide::Buy, WhaleLogSide::Buy),
            Some(TradeSide::Sell) => (WhaleSide::Sell, WhaleLogSide::Sell),
            None => return None,
        };
        let price_won = i64::try_from(tick.price.centi() / 100).unwrap_or(i64::MAX);
        if price_won <= 0 || tick.qty.0 == 0 {
            return None;
        }
        let qty = i64::try_from(tick.qty.0).unwrap_or(i64::MAX);
        let amount_won = price_won.saturating_mul(qty);
        if amount_won < WHALE_RECORD_MIN_WON {
            return None;
        }
        let at_ms = at.unix().saturating_mul(1_000);
        let sec = tick.hhmmss.secs();
        let venue = match tick.exchange {
            Some(Exchange::Krx) => WhaleLogVenue::Krx,
            Some(Exchange::Nxt) => WhaleLogVenue::Nxt,
            None => WhaleLogVenue::Combined,
        };
        let fingerprint = WhaleFingerprint { code, sec, side, price_won, qty: tick.qty.0 };
        let _ = self.deduper.is_duplicate_and_record(fingerprint, SourceOrigin::Local, at_ms);
        self.next_local_seq = self.next_local_seq.saturating_add(1);
        let record = WhaleLogRecord {
            seq: self.next_local_seq,
            at_ms,
            sec,
            symbol: Symbol::Stock(code).as_wire(),
            side: log_side,
            price_won,
            qty: tick.qty.0,
            amount_won,
            venue,
        };
        if self.local_records.len() < WHALE_BOARD_MAX_EVENTS {
            self.local_records.push(record.clone());
        }
        let (event, summary, _) = self.push_event(code, side, price_won, tick.qty.0, amount_won, UnixSeconds(at.unix()));
        Some(LocalWhaleApplied { event, summary, record })
    }

    pub fn restore_initial(&mut self, disk_local: Vec<WhaleLogRecord>, collector: Vec<KeyedWhaleRecord>, collector_active: bool) -> bool {
        let mut all_local = disk_local;
        let live_local = std::mem::take(&mut self.local_records);
        let mut max_seq = self.next_local_seq;
        for record in &all_local {
            max_seq = max_seq.max(record.seq);
        }
        all_local.extend(live_local);
        if collector_active || !collector.is_empty() {
            self.local_records = all_local;
            self.rebuild_merged(collector, collector_active);
            self.next_local_seq = max_seq;
            return !self.events.is_empty() || collector_active;
        }
        if all_local.is_empty() {
            self.next_local_seq = max_seq;
            return false;
        }
        self.events.clear();
        self.summaries.clear();
        self.deduper.clear();
        self.collector_active = false;
        self.has_collector_events = false;

        let mut ordered: Vec<(i64, u32, usize, WhaleLogRecord)> = all_local
            .into_iter()
            .enumerate()
            .map(|(idx, record)| (record.at_ms, record.sec, idx, record))
            .collect();
        ordered.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));

        let mut applied_any = false;
        for (_, _, _, record) in ordered {
            max_seq = max_seq.max(record.seq);
            let Some(parsed) = parse_record(&record) else {
                continue;
            };
            let _ = self.deduper.is_duplicate_and_record(parsed.fingerprint, SourceOrigin::Local, record.at_ms);
            if self.local_records.len() < WHALE_BOARD_MAX_EVENTS {
                self.local_records.push(record);
            }
            self.push_event(parsed.code, parsed.side, parsed.price_won, parsed.qty, parsed.amount_won, parsed.at);
            applied_any = true;
        }
        self.next_local_seq = max_seq;
        applied_any
    }

    pub fn apply_collector_batch(&mut self, records: Vec<KeyedWhaleRecord>) -> CollectorApply {
        self.apply_collector_batch_with_active(records, true)
    }

    pub fn apply_collector_records(&mut self, records: Vec<KeyedWhaleRecord>) -> Vec<(WhaleEvent, WhaleStockSummary)> {
        self.collector_active = true;
        self.has_collector_events = true;
        self.apply_collector_inner(records).0
    }

    pub fn apply_collector_batch_with_active(&mut self, records: Vec<KeyedWhaleRecord>, collector_active: bool) -> CollectorApply {
        if !self.has_collector_events {
            self.rebuild_merged(records, collector_active);
            return CollectorApply::Snapshot;
        }
        let active_changed = self.collector_active != collector_active;
        self.collector_active = collector_active;
        let (ticks, reordered) = self.apply_collector_inner(records);
        if active_changed || reordered || ticks.len() > COLLECTOR_TICK_BROADCAST_LIMIT {
            CollectorApply::Snapshot
        } else {
            CollectorApply::Ticks(ticks)
        }
    }

    fn apply_collector_inner(&mut self, mut records: Vec<KeyedWhaleRecord>) -> (Vec<(WhaleEvent, WhaleStockSummary)>, bool) {
        records.sort_by(|a, b| {
            a.record
                .at_ms
                .cmp(&b.record.at_ms)
                .then_with(|| a.record.sec.cmp(&b.record.sec))
                .then_with(|| a.key.cmp(&b.key))
                .then_with(|| a.record.seq.cmp(&b.record.seq))
        });
        let mut ticks = Vec::new();
        let mut reordered = false;
        for keyed in records {
            let Some(parsed) = parse_record(&keyed.record) else {
                continue;
            };
            let origin = SourceOrigin::Collector { key: keyed.key, generation: keyed.generation };
            if self.deduper.is_duplicate_and_record(parsed.fingerprint, origin, keyed.record.at_ms) {
                continue;
            }
            let (event, summary, inserted_front) = self.push_event(parsed.code, parsed.side, parsed.price_won, parsed.qty, parsed.amount_won, parsed.at);
            if !inserted_front {
                reordered = true;
            }
            ticks.push((event, summary));
        }
        (ticks, reordered)
    }

    fn rebuild_merged(&mut self, records: Vec<KeyedWhaleRecord>, collector_active: bool) {
        let local_records = std::mem::take(&mut self.local_records);
        self.events.clear();
        self.summaries.clear();
        self.deduper.clear();
        self.collector_active = collector_active;
        self.has_collector_events = collector_active || !records.is_empty();

        let mut merged_dedup = WhaleDeduper::default();
        let mut merged: Vec<(i64, u32, u8, WhaleLogRecord)> = Vec::with_capacity(records.len() + local_records.len());
        for keyed in records {
            let Some(parsed) = parse_record(&keyed.record) else {
                continue;
            };
            let origin = SourceOrigin::Collector { key: keyed.key, generation: keyed.generation };
            if merged_dedup.is_duplicate_and_record(parsed.fingerprint, origin, keyed.record.at_ms) {
                continue;
            }
            merged.push((keyed.record.at_ms, keyed.record.sec, 1, keyed.record));
        }

        for local in local_records {
            let Some(parsed) = parse_record(&local) else {
                continue;
            };
            if merged_dedup.is_duplicate_and_record(parsed.fingerprint, SourceOrigin::Local, local.at_ms) {
                continue;
            }
            merged.push((local.at_ms, local.sec, 0, local));
        }
        merged.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));

        self.deduper = merged_dedup;
        for (_, _, _, record) in merged {
            let Some(parsed) = parse_record(&record) else {
                continue;
            };
            self.push_event(parsed.code, parsed.side, parsed.price_won, parsed.qty, parsed.amount_won, parsed.at);
        }
    }

    fn push_event(
        &mut self,
        code: StockCode,
        side: WhaleSide,
        price_won: i64,
        qty: u64,
        amount_won: i64,
        at: UnixSeconds,
    ) -> (WhaleEvent, WhaleStockSummary, bool) {
        self.next_id = self.next_id.wrapping_add(1);
        let symbol = SymbolCode(Symbol::Stock(code).as_wire());
        let price = price_won as f64;
        let event = WhaleEvent {
            id: self.next_id,
            at,
            symbol: symbol.clone(),
            side,
            price,
            quantity: qty,
            amount_won,
        };
        let insert_pos = self.events.partition_point(|existing| existing.at > at);
        let inserted_front = insert_pos == 0;
        if insert_pos < WHALE_BOARD_MAX_EVENTS {
            self.events.insert(insert_pos, event.clone());
            if self.events.len() > WHALE_BOARD_MAX_EVENTS {
                self.events.pop_back();
            }
        }
        let summary = self.summaries.entry(code).or_insert_with(|| WhaleStockSummary {
            symbol,
            buy_count: 0,
            sell_count: 0,
            buy_won: 0,
            sell_won: 0,
            net_won: 0,
            max_buy_won: 0,
            max_sell_won: 0,
            last_price: price,
            last_at: at,
            tiers: Vec::new(),
        });
        add_to_tiers(&mut summary.tiers, side, amount_won, at);
        match side {
            WhaleSide::Buy => {
                summary.buy_count += 1;
                summary.buy_won = summary.buy_won.saturating_add(amount_won);
                summary.max_buy_won = summary.max_buy_won.max(amount_won);
            }
            WhaleSide::Sell => {
                summary.sell_count += 1;
                summary.sell_won = summary.sell_won.saturating_add(amount_won);
                summary.max_sell_won = summary.max_sell_won.max(amount_won);
            }
        }
        summary.net_won = summary.buy_won.saturating_sub(summary.sell_won);
        if at >= summary.last_at {
            summary.last_price = price;
            summary.last_at = at;
        }
        (event, summary.clone(), inserted_front)
    }

    pub fn snapshot_parts(&self) -> (Vec<WhaleEvent>, Vec<WhaleStockSummary>) {
        (self.tiered_snapshot_events(), self.summaries.values().cloned().collect())
    }

    pub fn snapshot(&self, watched_count: u32) -> ServerMessage {
        let (events, summaries) = self.snapshot_parts();
        ServerMessage::WhaleSnapshot { events, summaries, watched_count }
    }

    fn tiered_snapshot_events(&self) -> Vec<WhaleEvent> {
        if self.events.len() <= WHALE_MAX_EVENTS {
            return self.events.iter().cloned().collect();
        }
        let recent_end = WHALE_SNAPSHOT_RECENT_CAP.min(self.events.len());
        let mut older_large = Vec::with_capacity(WHALE_SNAPSHOT_LARGE_CAP);
        for index in recent_end..self.events.len() {
            if self.events[index].amount_won >= WHALE_SNAPSHOT_LARGE_MIN_WON {
                older_large.push(index);
                if older_large.len() == WHALE_SNAPSHOT_LARGE_CAP {
                    break;
                }
            }
        }
        let fill_needed = WHALE_MAX_EVENTS.saturating_sub(recent_end + older_large.len());
        let mut filler = Vec::with_capacity(fill_needed);
        if fill_needed > 0 {
            for index in recent_end..self.events.len() {
                if self.events[index].amount_won < WHALE_SNAPSHOT_LARGE_MIN_WON {
                    filler.push(index);
                    if filler.len() == fill_needed {
                        break;
                    }
                }
            }
        }
        let mut out = Vec::with_capacity(recent_end + older_large.len() + filler.len());
        for index in 0..recent_end {
            out.push(self.events[index].clone());
        }
        let mut large_pos = 0usize;
        let mut fill_pos = 0usize;
        while large_pos < older_large.len() && fill_pos < filler.len() {
            if older_large[large_pos] < filler[fill_pos] {
                out.push(self.events[older_large[large_pos]].clone());
                large_pos += 1;
            } else {
                out.push(self.events[filler[fill_pos]].clone());
                fill_pos += 1;
            }
        }
        for &index in &older_large[large_pos..] {
            out.push(self.events[index].clone());
        }
        for &index in &filler[fill_pos..] {
            out.push(self.events[index].clone());
        }
        out
    }

    pub fn clear(&mut self) {
        self.events.clear();
        self.summaries.clear();
        self.deduper.clear();
        self.local_records.clear();
        self.collector_active = false;
        self.has_collector_events = false;
        self.next_local_seq = 0;
    }
}

struct ParsedRecord {
    code: StockCode,
    side: WhaleSide,
    price_won: i64,
    qty: u64,
    amount_won: i64,
    at: UnixSeconds,
    fingerprint: WhaleFingerprint,
}

fn parse_record(record: &WhaleLogRecord) -> Option<ParsedRecord> {
    let code = StockCode::parse(&record.symbol).ok()?;
    if record.price_won <= 0 || record.qty == 0 || record.amount_won < WHALE_RECORD_MIN_WON {
        return None;
    }
    let side = match record.side {
        WhaleLogSide::Buy => WhaleSide::Buy,
        WhaleLogSide::Sell => WhaleSide::Sell,
    };
    let at = UnixSeconds(record.at_ms.div_euclid(1_000));
    let fingerprint = WhaleFingerprint {
        code,
        sec: record.sec,
        side,
        price_won: record.price_won,
        qty: record.qty,
    };
    Some(ParsedRecord { code, side, price_won: record.price_won, qty: record.qty, amount_won: record.amount_won, at, fingerprint })
}

#[cfg(test)]
mod tests {
    use domain::{Price, TimeOfDay, Volume};

    use super::*;

    fn sample_tick(code: &str, price_won: u64, qty: u64, side: Option<TradeSide>) -> RealTick {
        RealTick {
            symbol: Symbol::Stock(StockCode::parse(code).unwrap()),
            hhmmss: TimeOfDay::hms(10, 0, 0).unwrap(),
            price: Price::from_centi(price_won * 100).unwrap(),
            qty: Volume(qty),
            exchange: Some(Exchange::Krx),
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side,
        }
    }

    fn kst(sec: i64) -> KstTime {
        KstTime::from_unix(1_764_205_200 + sec)
    }

    fn keyed_record(key: &str, seq: u64, at_ms: i64, sec: u32, symbol: &str, side: WhaleLogSide, (price_won, qty): (i64, u64)) -> KeyedWhaleRecord {
        KeyedWhaleRecord {
            key: key.to_owned(),
            generation: 0,
            record: WhaleLogRecord {
                seq,
                at_ms,
                sec,
                symbol: symbol.to_owned(),
                side,
                price_won,
                qty,
                amount_won: price_won * qty as i64,
                venue: WhaleLogVenue::Krx,
            },
        }
    }

    #[test]
    fn ignores_trades_below_record_threshold_and_unsigned_auction_trades() {
        let mut board = WhaleBoard::default();
        let small = sample_tick("005930", 70_000, 100, Some(TradeSide::Buy));
        assert!(board.on_trade(&small, kst(1)).is_none());

        let unsigned_auction = sample_tick("005930", 70_000, 2_000, None);
        assert!(board.on_trade(&unsigned_auction, kst(2)).is_none());
        assert_eq!(board.event_count(), 0);

        let whale = sample_tick("005930", 70_000, 500, Some(TradeSide::Buy));
        let (event, summary) = board.on_trade(&whale, kst(3)).unwrap();
        assert_eq!(event.amount_won, 35_000_000);
        assert_eq!(event.side, WhaleSide::Buy);
        assert_eq!(summary.buy_count, 1);
        assert_eq!(summary.net_won, 35_000_000);
    }

    #[test]
    fn aggregates_buy_and_sell_per_stock_and_resets_on_clear() {
        let mut board = WhaleBoard::default();
        board.on_trade(&sample_tick("005930", 100_000, 1_000, Some(TradeSide::Buy)), kst(1)).unwrap();
        let (_, summary) = board.on_trade(&sample_tick("005930", 100_000, 400, Some(TradeSide::Sell)), kst(2)).unwrap();
        assert_eq!(summary.buy_count, 1);
        assert_eq!(summary.sell_count, 1);
        assert_eq!(summary.buy_won, 100_000_000);
        assert_eq!(summary.sell_won, 40_000_000);
        assert_eq!(summary.net_won, 60_000_000);

        board.clear();
        let ServerMessage::WhaleSnapshot { events, summaries, watched_count } = board.snapshot(12) else {
            panic!("expected WhaleSnapshot");
        };
        assert!(events.is_empty());
        assert!(summaries.is_empty());
        assert_eq!(watched_count, 12);
    }

    #[test]
    fn caps_snapshot_at_max_events_while_preserving_early_large_whales_and_full_summaries() {
        let mut board = WhaleBoard::default();
        let large_tick = sample_tick("005930", 100_000, 2_000, Some(TradeSide::Buy));
        for i in 0..50 {
            board.on_trade(&large_tick, kst(i)).unwrap();
        }
        let small_whale = sample_tick("000660", 200_000, 200, Some(TradeSide::Buy));
        for i in 0..2_500 {
            board.on_trade(&small_whale, kst(100 + i)).unwrap();
        }

        assert_eq!(board.event_count(), 2_550);
        let ServerMessage::WhaleSnapshot { events, summaries, .. } = board.snapshot(1) else {
            panic!("expected WhaleSnapshot");
        };
        assert_eq!(events.len(), WHALE_MAX_EVENTS);
        assert_eq!(events[0].id, 2_550);
        let preserved_large = events.iter().filter(|e| e.amount_won >= WHALE_SNAPSHOT_LARGE_MIN_WON).count();
        assert_eq!(preserved_large, 50);
        assert!(events.windows(2).all(|pair| pair[0].id > pair[1].id));

        let samsung = summaries.iter().find(|s| s.symbol.0 == "005930").unwrap();
        assert_eq!(samsung.buy_count, 50);
        assert_eq!(samsung.buy_won, 50 * 200_000_000);
        let hynix = summaries.iter().find(|s| s.symbol.0 == "000660").unwrap();
        assert_eq!(hynix.buy_count, 2_500);
        assert_eq!(hynix.buy_won, 2_500 * 40_000_000);
    }

    #[test]
    fn deduplicates_cross_key_handover_within_five_seconds_but_keeps_same_key_split_fills() {
        let mut board = WhaleBoard::default();
        let initial = vec![
            keyed_record("k1", 1, 1_764_205_200_000, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000)),
            keyed_record("k1", 2, 1_764_205_200_100, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000)),
        ];
        assert_eq!(board.apply_collector_batch(initial), CollectorApply::Snapshot);
        assert_eq!(board.event_count(), 2);

        let handover = vec![
            keyed_record("k2", 1, 1_764_205_202_000, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000)),
            keyed_record("k2", 2, 1_764_205_207_000, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000)),
        ];
        let CollectorApply::Ticks(ticks) = board.apply_collector_batch(handover) else {
            panic!("expected Ticks");
        };
        assert_eq!(ticks.len(), 1);
        assert_eq!(ticks[0].0.at, UnixSeconds(1_764_205_207));
        assert_eq!(board.event_count(), 3);
    }

    #[test]
    fn dynamic_promotion_from_local_to_collector_avoids_double_counting_and_stops_local_ingest() {
        let mut board = WhaleBoard::default();
        let t1 = sample_tick("005930", 70_000, 1_000, Some(TradeSide::Buy));
        let t2 = sample_tick("000660", 200_000, 200, Some(TradeSide::Sell));
        board.on_local_trade(&t1, kst(10)).unwrap();
        board.on_local_trade(&t2, kst(20)).unwrap();

        let collector_batch = vec![
            keyed_record("k1", 1, kst(20).unix() * 1_000 + 200, 36_000, "000660", WhaleLogSide::Sell, (200_000, 200)),
            keyed_record("k1", 2, kst(21).unix() * 1_000, 36_001, "035420", WhaleLogSide::Buy, (250_000, 100)),
        ];
        assert_eq!(board.apply_collector_batch(collector_batch), CollectorApply::Snapshot);
        assert!(board.is_collector_active());
        assert_eq!(board.event_count(), 3);

        let ServerMessage::WhaleSnapshot { summaries, .. } = board.snapshot(100) else {
            panic!("expected WhaleSnapshot");
        };
        assert_eq!(summaries.len(), 3);
        let hynix = summaries.iter().find(|s| s.symbol.0 == "000660").unwrap();
        assert_eq!(hynix.sell_count, 1);
        assert_eq!(hynix.sell_won, 40_000_000);

        assert!(board.on_local_trade(&t1, kst(30)).is_none());
    }

    #[test]
    fn handover_dedup_consumes_one_to_one_and_keeps_legitimate_second_split_fill() {
        let mut board = WhaleBoard::default();
        let initial = vec![keyed_record("k1", 1, 1_764_205_200_000, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000))];
        assert_eq!(board.apply_collector_batch(initial), CollectorApply::Snapshot);
        assert_eq!(board.event_count(), 1);

        let handover = vec![
            keyed_record("k2", 1, 1_764_205_201_000, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000)),
            keyed_record("k2", 2, 1_764_205_202_000, 36_000, "005930", WhaleLogSide::Buy, (70_000, 1_000)),
        ];
        let CollectorApply::Ticks(ticks) = board.apply_collector_batch(handover) else {
            panic!("expected Ticks");
        };
        assert_eq!(ticks.len(), 1);
        assert_eq!(ticks[0].0.at, UnixSeconds(1_764_205_202));
        assert_eq!(board.event_count(), 2);
    }

    #[test]
    fn restore_initial_preserves_chronological_order_when_live_local_tick_arrived_before_restore() {
        let mut board = WhaleBoard::default();
        let live_tick = sample_tick("005930", 80_000, 1_000, Some(TradeSide::Buy));
        board.on_local_trade(&live_tick, kst(100)).unwrap();

        let disk_record = WhaleLogRecord {
            seq: 1,
            at_ms: kst(10).unix() * 1_000,
            sec: 32_410,
            symbol: "005930".to_owned(),
            side: WhaleLogSide::Sell,
            price_won: 75_000,
            qty: 1_000,
            amount_won: 75_000_000,
            venue: WhaleLogVenue::Krx,
        };
        assert!(board.restore_initial(vec![disk_record], Vec::new(), false));
        let ServerMessage::WhaleSnapshot { events, summaries, .. } = board.snapshot(1) else {
            panic!("expected WhaleSnapshot");
        };
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].at, UnixSeconds(kst(100).unix()));
        assert_eq!(events[1].at, UnixSeconds(kst(10).unix()));
        assert_eq!(summaries[0].last_price, 80_000.0);
        assert_eq!(summaries[0].last_at, UnixSeconds(kst(100).unix()));
    }

    #[test]
    fn collector_demotion_accepts_local_fallback_and_repromotion_keeps_earlier_collector_events() {
        let mut board = WhaleBoard::default();
        let morning = vec![keyed_record("k1", 1, kst(10).unix() * 1_000, 32_410, "005930", WhaleLogSide::Buy, (75_000, 1_000))];
        assert_eq!(board.apply_collector_batch(morning), CollectorApply::Snapshot);
        assert!(board.is_collector_active());

        assert!(board.set_collector_active(false));
        let fallback_tick = sample_tick("000660", 200_000, 200, Some(TradeSide::Sell));
        assert!(board.on_local_trade(&fallback_tick, kst(50)).is_some());
        assert_eq!(board.event_count(), 2);

        let resumed = vec![
            keyed_record("k1", 2, kst(50).unix() * 1_000 + 300, 36_000, "000660", WhaleLogSide::Sell, (200_000, 200)),
            keyed_record("k1", 3, kst(60).unix() * 1_000, 36_010, "035420", WhaleLogSide::Buy, (250_000, 100)),
        ];
        assert_eq!(board.apply_collector_batch(resumed), CollectorApply::Snapshot);
        assert!(board.is_collector_active());
        assert_eq!(board.event_count(), 3);
        let ServerMessage::WhaleSnapshot { summaries, .. } = board.snapshot(100) else {
            panic!("expected WhaleSnapshot");
        };
        assert_eq!(summaries.len(), 3);
        let hynix = summaries.iter().find(|s| s.symbol.0 == "000660").unwrap();
        assert_eq!(hynix.sell_count, 1);
    }

    fn tier_totals(tiers: &[WhaleTier]) -> Vec<(u32, u32, u32, i64, i64, i64)> {
        tiers.iter().map(|tier| (tier.min_won, tier.buy_count, tier.sell_count, tier.buy_won, tier.sell_won, tier.last_at.0)).collect()
    }

    #[test]
    fn each_tier_counts_only_trades_at_or_above_its_own_amount() {
        let mut board = WhaleBoard::default();
        let mut second = 0;
        for min_won in WHALE_TIER_MIN_WON {
            board.on_trade(&sample_tick("005930", 1, u64::from(min_won) - 1, Some(TradeSide::Sell)), kst(second)).unwrap();
            board.on_trade(&sample_tick("005930", 1, u64::from(min_won), Some(TradeSide::Buy)), kst(second + 1)).unwrap();
            second += 2;
        }
        let at = |second| kst(second).unix();
        let (_, summaries) = board.snapshot_parts();
        assert_eq!((summaries[0].buy_count, summaries[0].sell_count), (5, 5));
        assert_eq!(
            tier_totals(&summaries[0].tiers),
            vec![
                (30_000_000, 5, 4, 980_000_000, 949_999_996, at(9)),
                (50_000_000, 4, 3, 950_000_000, 899_999_997, at(9)),
                (100_000_000, 3, 2, 900_000_000, 799_999_998, at(9)),
                (300_000_000, 2, 1, 800_000_000, 499_999_999, at(9)),
                (500_000_000, 1, 0, 500_000_000, 0, at(9)),
            ],
        );
    }

    #[test]
    fn tiers_keep_the_latest_time_of_their_own_trades_and_omit_amounts_never_reached() {
        let mut board = WhaleBoard::default();
        board.on_trade(&sample_tick("005930", 1, 60_000_000, Some(TradeSide::Buy)), kst(10)).unwrap();
        board.on_trade(&sample_tick("005930", 1, 40_000_000, Some(TradeSide::Buy)), kst(20)).unwrap();
        board.on_trade(&sample_tick("005930", 1, 10_000_000, Some(TradeSide::Buy)), kst(30)).unwrap();
        let (_, summaries) = board.snapshot_parts();
        assert_eq!(summaries[0].last_at, UnixSeconds(kst(30).unix()));
        assert_eq!(
            tier_totals(&summaries[0].tiers),
            vec![(30_000_000, 2, 0, 100_000_000, 0, kst(20).unix()), (50_000_000, 1, 0, 60_000_000, 0, kst(10).unix())],
        );
    }

    #[test]
    fn tiers_include_trades_dropped_from_the_snapshot_event_list() {
        let mut board = WhaleBoard::default();
        let traded = WHALE_MAX_EVENTS as i64 + 500;
        for second in 0..traded {
            board.on_trade(&sample_tick("005930", 1, 50_000_000, Some(TradeSide::Buy)), kst(second)).unwrap();
        }
        let (events, summaries) = board.snapshot_parts();
        assert_eq!(events.len(), WHALE_MAX_EVENTS);
        let tier = summaries[0].tiers.iter().find(|tier| tier.min_won == 50_000_000).unwrap();
        assert_eq!((i64::from(tier.buy_count), tier.buy_won), (traded, traded * 50_000_000));
    }

    #[test]
    fn tracks_single_trade_max_amounts_separately_from_cumulative_totals() {
        let mut board = WhaleBoard::default();
        for i in 0..10 {
            board.on_trade(&sample_tick("005930", 15_000, 1_000, Some(TradeSide::Buy)), kst(i)).unwrap();
        }
        board.on_trade(&sample_tick("005930", 120_000, 1_000, Some(TradeSide::Sell)), kst(20)).unwrap();
        let ServerMessage::WhaleSnapshot { summaries, .. } = board.snapshot(1) else {
            panic!("expected WhaleSnapshot");
        };
        let samsung = summaries.iter().find(|s| s.symbol.0 == "005930").unwrap();
        assert_eq!(samsung.buy_won, 150_000_000);
        assert_eq!(samsung.max_buy_won, 15_000_000);
        assert_eq!(samsung.sell_won, 120_000_000);
        assert_eq!(samsung.max_sell_won, 120_000_000);
    }

    #[test]
    fn recovery_preserves_second_split_fill_and_deduplicates_multi_key_duplicates_of_fallback_trade() {
        let mut board = WhaleBoard::default();
        let morning = vec![keyed_record("k1", 1, kst(10).unix() * 1_000, 32_410, "005930", WhaleLogSide::Buy, (75_000, 1_000))];
        assert_eq!(board.apply_collector_batch(morning), CollectorApply::Snapshot);

        assert!(board.set_collector_active(false));
        let fallback_tick = sample_tick("000660", 200_000, 200, Some(TradeSide::Sell));
        assert!(board.on_local_trade(&fallback_tick, kst(50)).is_some());
        let later_local = sample_tick("035420", 250_000, 100, Some(TradeSide::Buy));
        assert!(board.on_local_trade(&later_local, kst(90)).is_some());
        assert_eq!(board.event_count(), 3);

        let resumed = vec![
            keyed_record("k1", 2, kst(50).unix() * 1_000 + 100, 36_000, "000660", WhaleLogSide::Sell, (200_000, 200)),
            keyed_record("k2", 1, kst(50).unix() * 1_000 + 200, 36_000, "000660", WhaleLogSide::Sell, (200_000, 200)),
            keyed_record("k1", 3, kst(50).unix() * 1_000 + 300, 36_000, "000660", WhaleLogSide::Sell, (200_000, 200)),
            keyed_record("k2", 2, kst(50).unix() * 1_000 + 400, 36_000, "000660", WhaleLogSide::Sell, (200_000, 200)),
        ];
        assert_eq!(board.apply_collector_batch(resumed), CollectorApply::Snapshot);
        assert_eq!(board.event_count(), 4);
        let ServerMessage::WhaleSnapshot { summaries, .. } = board.snapshot(100) else {
            panic!("expected WhaleSnapshot");
        };
        let hynix = summaries.iter().find(|s| s.symbol.0 == "000660").unwrap();
        assert_eq!(hynix.sell_count, 2);
        assert_eq!(hynix.sell_won, 80_000_000);
        assert_eq!(hynix.max_sell_won, 40_000_000);
    }

    #[test]
    fn out_of_order_collector_record_preserves_newest_first_order_and_summary_last_price() {
        let mut board = WhaleBoard::default();
        let initial = vec![keyed_record("k1", 1, kst(100).unix() * 1_000, 32_500, "005930", WhaleLogSide::Buy, (80_000, 1_000))];
        assert_eq!(board.apply_collector_batch(initial), CollectorApply::Snapshot);

        let delayed_earlier = vec![keyed_record("k2", 1, kst(60).unix() * 1_000, 32_460, "005930", WhaleLogSide::Sell, (76_000, 1_000))];
        assert_eq!(board.apply_collector_batch(delayed_earlier), CollectorApply::Snapshot);

        let ServerMessage::WhaleSnapshot { events, summaries, .. } = board.snapshot(10) else {
            panic!("expected WhaleSnapshot");
        };
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].at, UnixSeconds(kst(100).unix()));
        assert_eq!(events[0].price, 80_000.0);
        assert_eq!(events[1].at, UnixSeconds(kst(60).unix()));
        assert_eq!(events[1].price, 76_000.0);
        let samsung = summaries.iter().find(|s| s.symbol.0 == "005930").unwrap();
        assert_eq!(samsung.last_at, UnixSeconds(kst(100).unix()));
        assert_eq!(samsung.last_price, 80_000.0);
        assert_eq!(samsung.buy_count, 1);
        assert_eq!(samsung.sell_count, 1);

        assert!(board.set_collector_active(false));
        let local_later = sample_tick("005930", 82_000, 1_000, Some(TradeSide::Buy));
        assert!(board.on_local_trade(&local_later, kst(120)).is_some());
        let delayed_after_demote = vec![keyed_record("k1", 2, kst(110).unix() * 1_000, 32_510, "005930", WhaleLogSide::Sell, (79_000, 1_000))];
        assert_eq!(board.apply_collector_batch_with_active(delayed_after_demote, false), CollectorApply::Snapshot);
        assert!(!board.is_collector_active());
        let ServerMessage::WhaleSnapshot { events, summaries, .. } = board.snapshot(10) else {
            panic!("expected WhaleSnapshot");
        };
        let times: Vec<i64> = events.iter().map(|e| e.at.0).collect();
        assert_eq!(times, vec![kst(120).unix(), kst(110).unix(), kst(100).unix(), kst(60).unix()]);
        let samsung = summaries.iter().find(|s| s.symbol.0 == "005930").unwrap();
        assert_eq!(samsung.last_at, UnixSeconds(kst(120).unix()));
        assert_eq!(samsung.last_price, 82_000.0);
    }
}
