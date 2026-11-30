use std::collections::{BTreeMap, VecDeque};

use crate::micro::{BookSideLevel, MicroSide};

const BPS_SCALE: u128 = 10_000;
const MINUTE_MS: u128 = 60_000;
const SINGLE_PRICE_MAX_LEVELS: usize = 3;
const MEDIAN_SAMPLE_EVERY_MS: i64 = 1_000;
const LOT_MERGE_MS: i64 = 1_000;
const FLOW_BUCKET_MS: i64 = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FreshWallConfig {
    pub window_ms: i64,
    pub persist_ms: i64,
    pub level_median_window_ms: i64,
    pub flow_window_ms: i64,
    pub zone_level_bps: u32,
    pub zone_multiple_bps: u32,
    pub peak_multiple_bps: u32,
    pub min_absorb_ms: i64,
    pub end_remaining_bps: u32,
    pub change_step_bps: u32,
    pub max_levels_per_side: usize,
    pub max_lots_per_level: usize,
}

pub const FRESH_WALL_DEFAULT_WINDOW_MS: i64 = 600_000;

impl Default for FreshWallConfig {
    fn default() -> Self {
        Self {
            window_ms: FRESH_WALL_DEFAULT_WINDOW_MS,
            persist_ms: 3_000,
            level_median_window_ms: 300_000,
            flow_window_ms: 1_200_000,
            zone_level_bps: 5_000,
            zone_multiple_bps: 40_000,
            peak_multiple_bps: 30_000,
            min_absorb_ms: 60_000,
            end_remaining_bps: 2_500,
            change_step_bps: 1_000,
            max_levels_per_side: 40,
            max_lots_per_level: 16,
        }
    }
}

impl FreshWallConfig {
    pub fn with_window_ms(self, window_ms: i64) -> Self {
        Self { window_ms: window_ms.max(1), ..self }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FreshWall {
    pub id: u32,
    pub side: MicroSide,
    pub low_won: u64,
    pub high_won: u64,
    pub born_ms: i64,
    pub added_from_ms: i64,
    pub added_to_ms: i64,
    pub qty: u64,
    pub peak_qty: u64,
    pub level_median_qty: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FreshWallChange {
    Appeared(FreshWall),
    Changed(FreshWall),
    Ended { wall: FreshWall, ended_ms: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AddedAt {
    Unknown,
    Between { from_ms: i64, to_ms: i64 },
}

#[derive(Debug, Clone, Copy)]
struct Lot {
    qty: u64,
    added: AddedAt,
    wall: Option<u32>,
}

impl Lot {
    fn fresh_qty(&self, now_ms: i64, window_ms: i64) -> u64 {
        let AddedAt::Between { from_ms, to_ms } = self.added else {
            return 0;
        };
        let window_start = now_ms - window_ms;
        if to_ms <= from_ms {
            return if from_ms >= window_start { self.qty } else { 0 };
        }
        let overlap = (to_ms.min(now_ms) - from_ms.max(window_start)).max(0);
        ((u128::from(self.qty) * overlap as u128) / (to_ms - from_ms) as u128) as u64
    }

    fn is_mostly_fresh(&self, now_ms: i64, window_ms: i64) -> bool {
        self.qty > 0 && self.fresh_qty(now_ms, window_ms).saturating_mul(2) >= self.qty
    }
}

#[derive(Debug, Clone, Default)]
struct Level {
    lots: Vec<Lot>,
    last_qty: u64,
    hidden_since_ms: Option<i64>,
}

impl Level {
    fn total(&self) -> u64 {
        self.lots.iter().map(|lot| lot.qty).sum()
    }

    fn consume_oldest(&mut self, qty: u64) {
        let mut left = qty;
        for lot in &mut self.lots {
            if left == 0 {
                break;
            }
            let taken = left.min(lot.qty);
            lot.qty -= taken;
            left -= taken;
        }
        self.lots.retain(|lot| lot.qty > 0);
    }

    fn cancel_newest(&mut self, qty: u64) {
        let mut left = qty;
        for lot in self.lots.iter_mut().rev() {
            if left == 0 {
                break;
            }
            let taken = left.min(lot.qty);
            lot.qty -= taken;
            left -= taken;
        }
        self.lots.retain(|lot| lot.qty > 0);
    }

    fn add(&mut self, qty: u64, added: AddedAt, max_lots: usize) {
        if qty == 0 {
            return;
        }
        if let (Some(last), AddedAt::Between { from_ms, to_ms }) = (self.lots.last_mut(), added)
            && last.wall.is_none()
            && let AddedAt::Between { from_ms: last_from, to_ms: last_to } = last.added
            && last_to == last_from
            && from_ms == to_ms
            && from_ms - last_to <= LOT_MERGE_MS
        {
            last.qty += qty;
            last.added = AddedAt::Between { from_ms: last_from, to_ms };
            return;
        }
        self.lots.push(Lot { qty, added, wall: None });
        while self.lots.len() > max_lots.max(2) {
            let Some(pair) = (0..self.lots.len() - 1).find(|&i| self.lots[i].wall == self.lots[i + 1].wall) else {
                break;
            };
            let next = self.lots.remove(pair + 1);
            let lot = &mut self.lots[pair];
            lot.qty += next.qty;
            lot.added = merge_added(lot.added, next.added);
        }
    }

    fn reconcile(&mut self, qty_now: u64, added: AddedAt, max_lots: usize) {
        let total = self.total();
        if qty_now > total {
            self.add(qty_now - total, added, max_lots);
        } else if qty_now < total {
            self.cancel_newest(total - qty_now);
        }
        self.last_qty = qty_now;
    }

    fn untagged_fresh(&self, now_ms: i64, window_ms: i64) -> u64 {
        self.lots.iter().filter(|lot| lot.wall.is_none() && lot.is_mostly_fresh(now_ms, window_ms)).map(|lot| lot.qty).sum()
    }

    fn wall_qty(&self, id: u32) -> u64 {
        self.lots.iter().filter(|lot| lot.wall == Some(id)).map(|lot| lot.qty).sum()
    }
}

fn merge_added(a: AddedAt, b: AddedAt) -> AddedAt {
    match (a, b) {
        (AddedAt::Between { from_ms: af, to_ms: at }, AddedAt::Between { from_ms: bf, to_ms: bt }) => AddedAt::Between { from_ms: af.min(bf), to_ms: at.max(bt) },
        _ => AddedAt::Unknown,
    }
}

#[derive(Debug, Clone, Copy)]
struct Pending {
    low_won: u64,
    high_won: u64,
    first_ms: i64,
    frames: u32,
}

#[derive(Debug, Clone, Copy)]
struct Zone {
    low_won: u64,
    high_won: u64,
    fresh_qty: u64,
    fresh_won: u128,
    top_qty: u64,
}

#[derive(Debug, Clone)]
struct SideBook {
    side: MicroSide,
    levels: BTreeMap<u64, Level>,
    edge_won: Option<u64>,
    exec: Vec<(u64, u64)>,
    medians: VecDeque<(i64, u64)>,
    median_qty: u64,
    pending: Vec<Pending>,
    walls: Vec<FreshWall>,
    reported_qty: BTreeMap<u32, u64>,
}

impl SideBook {
    fn new(side: MicroSide) -> Self {
        Self {
            side,
            levels: BTreeMap::new(),
            edge_won: None,
            exec: Vec::new(),
            medians: VecDeque::new(),
            median_qty: 0,
            pending: Vec::new(),
            walls: Vec::new(),
            reported_qty: BTreeMap::new(),
        }
    }

    fn beyond(&self, price_won: u64, edge_won: u64) -> bool {
        match self.side {
            MicroSide::Ask => price_won > edge_won,
            MicroSide::Bid => price_won < edge_won,
        }
    }

    fn outward(&self, levels: &[BookSideLevel]) -> Vec<(u64, u64)> {
        let mut visible: Vec<(u64, u64)> = levels.iter().filter(|level| level.price_won > 0 && level.qty > 0).map(|level| (level.price_won, level.qty)).collect();
        match self.side {
            MicroSide::Ask => visible.sort_unstable_by_key(|&(price, _)| price),
            MicroSide::Bid => visible.sort_unstable_by_key(|&(price, _)| std::cmp::Reverse(price)),
        }
        visible.dedup_by_key(|&mut (price, _)| price);
        visible
    }

    fn record_exec(&mut self, price_won: u64, qty: u64) {
        match self.exec.iter_mut().find(|(price, _)| *price == price_won) {
            Some((_, total)) => *total += qty,
            None => self.exec.push((price_won, qty)),
        }
    }

    fn clear(&mut self, ended_ms: i64, out: &mut Vec<FreshWallChange>) {
        for wall in self.walls.drain(..) {
            out.push(FreshWallChange::Ended { wall, ended_ms });
        }
        self.levels.clear();
        self.edge_won = None;
        self.exec.clear();
        self.pending.clear();
        self.reported_qty.clear();
    }

    fn update_levels(&mut self, now_ms: i64, visible: &[(u64, u64)], config: &FreshWallConfig) {
        let edge_now = visible.last().map(|&(price, _)| price);
        let prev_edge = self.edge_won;
        let mut prices: Vec<u64> = self.levels.keys().copied().chain(visible.iter().map(|&(price, _)| price)).collect();
        prices.sort_unstable();
        prices.dedup();
        let exec = std::mem::take(&mut self.exec);
        for price in prices {
            let observable = edge_now.is_some_and(|edge| !self.beyond(price, edge));
            let qty_now = visible.iter().find(|&&(p, _)| p == price).map_or(0, |&(_, qty)| qty);
            let revealed = prev_edge.is_none_or(|edge| self.beyond(price, edge));
            let Some(level) = self.levels.get_mut(&price) else {
                if observable && qty_now > 0 {
                    let added = if revealed { AddedAt::Unknown } else { AddedAt::Between { from_ms: now_ms, to_ms: now_ms } };
                    let mut level = Level::default();
                    level.reconcile(qty_now, added, config.max_lots_per_level);
                    self.levels.insert(price, level);
                }
                continue;
            };
            if !observable {
                level.hidden_since_ms.get_or_insert(now_ms);
                continue;
            }
            let added = match level.hidden_since_ms.take() {
                Some(since_ms) => AddedAt::Between { from_ms: since_ms, to_ms: now_ms },
                None => {
                    let executed = exec.iter().find(|&&(p, _)| p == price).map_or(0, |&(_, qty)| qty);
                    level.consume_oldest(executed);
                    AddedAt::Between { from_ms: now_ms, to_ms: now_ms }
                }
            };
            level.reconcile(qty_now, added, config.max_lots_per_level);
            if level.lots.is_empty() {
                self.levels.remove(&price);
            }
        }
        self.edge_won = edge_now;
        self.evict_far_levels(config.max_levels_per_side);
    }

    fn evict_far_levels(&mut self, max_levels: usize) {
        while self.levels.len() > max_levels.max(1) {
            let far = match self.side {
                MicroSide::Ask => self.levels.keys().next_back().copied(),
                MicroSide::Bid => self.levels.keys().next().copied(),
            };
            let Some(far) = far else {
                break;
            };
            self.levels.remove(&far);
        }
    }

    fn sample_median(&mut self, now_ms: i64, visible: &[(u64, u64)], config: &FreshWallConfig) {
        if visible.is_empty() || self.medians.back().is_some_and(|&(at, _)| now_ms - at < MEDIAN_SAMPLE_EVERY_MS) {
            return;
        }
        let mut qtys: Vec<u64> = visible.iter().map(|&(_, qty)| qty).collect();
        self.medians.push_back((now_ms, median(&mut qtys)));
        let cutoff = now_ms - config.level_median_window_ms.max(1);
        while self.medians.front().is_some_and(|&(at, _)| at <= cutoff) {
            self.medians.pop_front();
        }
        let mut samples: Vec<u64> = self.medians.iter().map(|&(_, qty)| qty).collect();
        self.median_qty = median(&mut samples);
    }

    fn covered(&self, price_won: u64) -> bool {
        self.walls.iter().any(|wall| (wall.low_won..=wall.high_won).contains(&price_won))
    }

    fn zones(&self, now_ms: i64, visible: &[(u64, u64)], config: &FreshWallConfig) -> Vec<Zone> {
        let floor = (u128::from(self.median_qty) * u128::from(config.zone_level_bps) / BPS_SCALE) as u64;
        let mut zones: Vec<Zone> = Vec::new();
        let mut open = false;
        for &(price, _) in visible {
            let fresh = if self.covered(price) { 0 } else { self.levels.get(&price).map_or(0, |level| level.untagged_fresh(now_ms, config.window_ms)) };
            if fresh == 0 || fresh < floor {
                open = false;
                continue;
            }
            match zones.last_mut() {
                Some(zone) if open => {
                    zone.low_won = zone.low_won.min(price);
                    zone.high_won = zone.high_won.max(price);
                    zone.fresh_qty += fresh;
                    zone.fresh_won += u128::from(fresh) * u128::from(price);
                    zone.top_qty = zone.top_qty.max(fresh);
                }
                _ => zones.push(Zone { low_won: price, high_won: price, fresh_qty: fresh, fresh_won: u128::from(fresh) * u128::from(price), top_qty: fresh }),
            }
            open = true;
        }
        zones
    }

    fn qualifies(&self, zone: &Zone, flow_won_per_minute: Option<u128>, config: &FreshWallConfig) -> bool {
        if self.median_qty == 0 {
            return false;
        }
        let median = u128::from(self.median_qty);
        let big_enough = u128::from(zone.fresh_qty) * BPS_SCALE >= median * u128::from(config.zone_multiple_bps);
        let concentrated = u128::from(zone.top_qty) * BPS_SCALE >= median * u128::from(config.peak_multiple_bps);
        let slow_to_absorb = flow_won_per_minute.is_none_or(|flow| zone.fresh_won * MINUTE_MS >= flow * config.min_absorb_ms.max(0) as u128);
        big_enough && concentrated && slow_to_absorb
    }

    fn detect(&mut self, now_ms: i64, visible: &[(u64, u64)], flow_won_per_minute: Option<u128>, config: &FreshWallConfig, next_id: &mut u32, out: &mut Vec<FreshWallChange>) {
        self.grow_walls(now_ms);
        let candidates: Vec<Zone> = self.zones(now_ms, visible, config).into_iter().filter(|zone| self.qualifies(zone, flow_won_per_minute, config)).collect();
        let mut kept = Vec::with_capacity(candidates.len());
        for zone in candidates {
            let mut pending = match self.pending.iter().position(|p| p.low_won <= zone.high_won && zone.low_won <= p.high_won) {
                Some(index) => self.pending.swap_remove(index),
                None => Pending { low_won: zone.low_won, high_won: zone.high_won, first_ms: now_ms, frames: 0 },
            };
            pending.low_won = zone.low_won;
            pending.high_won = zone.high_won;
            pending.frames += 1;
            if pending.frames >= 2 && now_ms - pending.first_ms >= config.persist_ms {
                if let Some(wall) = self.birth(now_ms, &zone, config, *next_id) {
                    *next_id = next_id.wrapping_add(1);
                    self.reported_qty.insert(wall.id, wall.qty);
                    self.walls.push(wall);
                    out.push(FreshWallChange::Appeared(wall));
                }
            } else {
                kept.push(pending);
            }
        }
        self.pending = kept;
        self.refresh_walls(now_ms, config, out);
    }

    fn birth(&mut self, now_ms: i64, zone: &Zone, config: &FreshWallConfig, id: u32) -> Option<FreshWall> {
        let mut qty = 0u64;
        let mut added_from_ms = now_ms;
        let mut added_to_ms = i64::MIN;
        for (_, level) in self.levels.range_mut(zone.low_won..=zone.high_won) {
            for lot in &mut level.lots {
                if lot.wall.is_some() || !lot.is_mostly_fresh(now_ms, config.window_ms) {
                    continue;
                }
                lot.wall = Some(id);
                qty += lot.qty;
                if let AddedAt::Between { from_ms, to_ms } = lot.added {
                    added_from_ms = added_from_ms.min(from_ms);
                    added_to_ms = added_to_ms.max(to_ms);
                }
            }
        }
        if qty == 0 {
            return None;
        }
        Some(FreshWall {
            id,
            side: self.side,
            low_won: zone.low_won,
            high_won: zone.high_won,
            born_ms: now_ms,
            added_from_ms,
            added_to_ms: added_to_ms.max(added_from_ms),
            qty,
            peak_qty: qty,
            level_median_qty: self.median_qty,
        })
    }

    fn grow_walls(&mut self, now_ms: i64) {
        for wall in &self.walls {
            for (_, level) in self.levels.range_mut(wall.low_won..=wall.high_won) {
                for lot in &mut level.lots {
                    if lot.wall.is_none()
                        && let AddedAt::Between { from_ms, to_ms } = lot.added
                        && from_ms >= wall.born_ms
                        && to_ms <= now_ms
                    {
                        lot.wall = Some(wall.id);
                    }
                }
            }
        }
    }

    fn refresh_walls(&mut self, now_ms: i64, config: &FreshWallConfig, out: &mut Vec<FreshWallChange>) {
        let mut alive = Vec::with_capacity(self.walls.len());
        for mut wall in std::mem::take(&mut self.walls) {
            let qty: u64 = self.levels.range(wall.low_won..=wall.high_won).map(|(_, level)| level.wall_qty(wall.id)).sum();
            wall.qty = qty;
            wall.peak_qty = wall.peak_qty.max(qty);
            let peak = u128::from(wall.peak_qty.max(1));
            if u128::from(qty) * BPS_SCALE <= peak * u128::from(config.end_remaining_bps) {
                self.reported_qty.remove(&wall.id);
                out.push(FreshWallChange::Ended { wall, ended_ms: now_ms });
                continue;
            }
            let reported = self.reported_qty.get(&wall.id).copied().unwrap_or(0);
            if u128::from(qty.abs_diff(reported)) * BPS_SCALE >= peak * u128::from(config.change_step_bps) {
                self.reported_qty.insert(wall.id, qty);
                out.push(FreshWallChange::Changed(wall));
            }
            alive.push(wall);
        }
        self.walls = alive;
    }
}

fn median(values: &mut [u64]) -> u64 {
    if values.is_empty() {
        return 0;
    }
    values.sort_unstable();
    let mid = values.len() / 2;
    if values.len() % 2 == 1 { values[mid] } else { (values[mid - 1] + values[mid]) / 2 }
}

#[derive(Debug, Clone)]
struct TradeFlow {
    buckets: VecDeque<(i64, u128)>,
    total_won: u128,
    first_ms: Option<i64>,
}

impl TradeFlow {
    fn new() -> Self {
        Self { buckets: VecDeque::new(), total_won: 0, first_ms: None }
    }

    fn record(&mut self, recv_ms: i64, won: u128) {
        self.first_ms.get_or_insert(recv_ms);
        let bucket = recv_ms.div_euclid(FLOW_BUCKET_MS);
        match self.buckets.back_mut() {
            Some((at, total)) if *at == bucket => *total += won,
            _ => self.buckets.push_back((bucket, won)),
        }
        self.total_won += won;
    }

    fn per_minute(&mut self, now_ms: i64, window_ms: i64) -> Option<u128> {
        let window_ms = window_ms.max(MINUTE_MS as i64);
        let cutoff = (now_ms - window_ms).div_euclid(FLOW_BUCKET_MS);
        while let Some(&(at, won)) = self.buckets.front() {
            if at > cutoff {
                break;
            }
            self.buckets.pop_front();
            self.total_won -= won;
        }
        let first_ms = self.first_ms?;
        if self.total_won == 0 {
            return None;
        }
        let span_ms = (now_ms - first_ms).clamp(MINUTE_MS as i64, window_ms) as u128;
        Some(self.total_won * MINUTE_MS / span_ms)
    }
}

#[derive(Debug, Clone)]
pub struct FreshWallTracker {
    config: FreshWallConfig,
    asks: SideBook,
    bids: SideBook,
    flow: TradeFlow,
    next_id: u32,
}

impl Default for FreshWallTracker {
    fn default() -> Self {
        Self::new(FreshWallConfig::default())
    }
}

impl FreshWallTracker {
    pub fn new(config: FreshWallConfig) -> Self {
        Self { config, asks: SideBook::new(MicroSide::Ask), bids: SideBook::new(MicroSide::Bid), flow: TradeFlow::new(), next_id: 1 }
    }

    pub fn config(&self) -> FreshWallConfig {
        self.config
    }

    pub fn active(&self) -> impl Iterator<Item = &FreshWall> {
        self.asks.walls.iter().chain(self.bids.walls.iter())
    }

    pub fn reset(&mut self, recv_ms: i64) -> Vec<FreshWallChange> {
        let mut out = Vec::new();
        self.asks.clear(recv_ms, &mut out);
        self.bids.clear(recv_ms, &mut out);
        out
    }

    pub fn on_trade(&mut self, recv_ms: i64, price_won: u64, signed_qty: i64) {
        if price_won == 0 || signed_qty == 0 {
            return;
        }
        let qty = signed_qty.unsigned_abs();
        let book = if signed_qty > 0 { &mut self.asks } else { &mut self.bids };
        book.record_exec(price_won, qty);
        self.flow.record(recv_ms, u128::from(price_won) * u128::from(qty));
    }

    pub fn on_book(&mut self, recv_ms: i64, asks: &[BookSideLevel], bids: &[BookSideLevel]) -> Vec<FreshWallChange> {
        let visible_asks = self.asks.outward(asks);
        let visible_bids = self.bids.outward(bids);
        if visible_asks.len() <= SINGLE_PRICE_MAX_LEVELS && visible_bids.len() <= SINGLE_PRICE_MAX_LEVELS {
            return self.reset(recv_ms);
        }
        let config = self.config;
        let flow = self.flow.per_minute(recv_ms, config.flow_window_ms);
        let mut out = Vec::new();
        for (book, visible) in [(&mut self.asks, &visible_asks), (&mut self.bids, &visible_bids)] {
            if visible.is_empty() {
                book.clear(recv_ms, &mut out);
                continue;
            }
            book.update_levels(recv_ms, visible, &config);
            book.sample_median(recv_ms, visible, &config);
            book.detect(recv_ms, visible, flow, &config, &mut self.next_id, &mut out);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEC: i64 = 1_000;

    fn ladder(start: u64, step: i64, qtys: &[u64]) -> Vec<BookSideLevel> {
        qtys.iter()
            .enumerate()
            .map(|(i, &qty)| BookSideLevel { price_won: (start as i64 + step * i as i64) as u64, qty })
            .collect()
    }

    fn asks_from(start: u64, qtys: &[u64]) -> Vec<BookSideLevel> {
        ladder(start, 10, qtys)
    }

    fn bids_from(start: u64, qtys: &[u64]) -> Vec<BookSideLevel> {
        ladder(start, -10, qtys)
    }

    fn flat(qty: u64) -> [u64; 10] {
        [qty; 10]
    }

    fn appeared(changes: &[FreshWallChange]) -> Vec<FreshWall> {
        changes
            .iter()
            .filter_map(|change| match change {
                FreshWallChange::Appeared(wall) => Some(*wall),
                _ => None,
            })
            .collect()
    }

    fn ended(changes: &[FreshWallChange]) -> Vec<FreshWall> {
        changes
            .iter()
            .filter_map(|change| match change {
                FreshWallChange::Ended { wall, .. } => Some(*wall),
                _ => None,
            })
            .collect()
    }

    fn run(tracker: &mut FreshWallTracker, from_sec: i64, to_sec: i64, asks: &[BookSideLevel], bids: &[BookSideLevel]) -> Vec<FreshWallChange> {
        let mut out = Vec::new();
        for sec in from_sec..to_sec {
            out.extend(tracker.on_book(sec * SEC, asks, bids));
        }
        out
    }

    #[test]
    fn quantity_present_from_the_first_frame_is_never_fresh() {
        let mut tracker = FreshWallTracker::default();
        let mut asks = flat(500);
        asks[3] = 8_000;
        let changes = run(&mut tracker, 0, 120, &asks_from(18_340, &asks), &bids_from(18_330, &flat(500)));
        assert!(appeared(&changes).is_empty());
    }

    #[test]
    fn quantity_added_inside_the_window_becomes_a_wall_after_it_persists() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        let mut changes = run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        assert!(appeared(&changes).is_empty());
        let mut asks = flat(500);
        asks[3] += 2_500;
        asks[4] += 2_500;
        asks[5] += 2_000;
        changes = run(&mut tracker, 60, 62, &asks_from(18_340, &asks), &bids);
        assert!(appeared(&changes).is_empty());
        changes = run(&mut tracker, 62, 64, &asks_from(18_340, &asks), &bids);
        let walls = appeared(&changes);
        assert_eq!(walls.len(), 1);
        let wall = walls[0];
        assert_eq!(wall.side, MicroSide::Ask);
        assert_eq!((wall.low_won, wall.high_won), (18_370, 18_390));
        assert_eq!(wall.qty, 7_000);
        assert_eq!(wall.added_from_ms, 60 * SEC);
        assert_eq!(wall.level_median_qty, 500);
    }

    #[test]
    fn bid_side_is_detected_symmetrically() {
        let mut tracker = FreshWallTracker::default();
        let asks = asks_from(18_340, &flat(500));
        run(&mut tracker, 0, 60, &asks, &bids_from(18_330, &flat(500)));
        let mut bids = flat(500);
        bids[2] += 4_000;
        let changes = run(&mut tracker, 60, 65, &asks, &bids_from(18_330, &bids));
        let walls = appeared(&changes);
        assert_eq!(walls.len(), 1);
        assert_eq!(walls[0].side, MicroSide::Bid);
        assert_eq!((walls[0].low_won, walls[0].high_won), (18_310, 18_310));
        assert_eq!(walls[0].qty, 4_000);
    }

    #[test]
    fn quantity_older_than_the_window_is_not_fresh() {
        let config = FreshWallConfig::default().with_window_ms(30 * SEC);
        let mut tracker = FreshWallTracker::new(config);
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let mut asks = flat(500);
        asks[4] += 6_000;
        let asks = asks_from(18_340, &asks);
        tracker.on_book(60 * SEC, &asks, &bids);
        let changes = run(&mut tracker, 100, 110, &asks, &bids);
        assert!(appeared(&changes).is_empty());
        assert_eq!(tracker.config().window_ms, 30 * SEC);
    }

    #[test]
    fn a_price_revealed_at_the_far_edge_is_not_a_fresh_wall() {
        let mut tracker = FreshWallTracker::default();
        let bids_low = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids_low);
        let mut shifted = flat(500);
        shifted[9] = 8_000;
        let changes = run(&mut tracker, 60, 90, &asks_from(18_350, &shifted), &bids_from(18_340, &flat(500)));
        assert!(appeared(&changes).is_empty());
    }

    #[test]
    fn quantity_added_while_hidden_carries_the_hidden_interval() {
        let mut tracker = FreshWallTracker::default();
        let bids_at = |best: u64| bids_from(best, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids_at(18_330));
        run(&mut tracker, 60, 120, &asks_from(18_280, &flat(500)), &bids_at(18_270));
        let mut back = flat(500);
        back[4] += 6_000;
        let changes = run(&mut tracker, 120, 125, &asks_from(18_340, &back), &bids_at(18_330));
        let walls = appeared(&changes);
        assert_eq!(walls.len(), 1);
        assert_eq!((walls[0].low_won, walls[0].high_won), (18_380, 18_380));
        assert_eq!(walls[0].added_from_ms, 60 * SEC);
        assert_eq!(walls[0].added_to_ms, 120 * SEC);
    }

    #[test]
    fn executions_eat_older_quantity_before_the_wall() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let mut asks = flat(500);
        asks[0] += 4_000;
        let changes = run(&mut tracker, 60, 65, &asks_from(18_340, &asks), &bids);
        assert_eq!(appeared(&changes)[0].qty, 4_000);
        tracker.on_trade(65 * SEC, 18_340, 500);
        asks[0] -= 500;
        let changes = tracker.on_book(65 * SEC, &asks_from(18_340, &asks), &bids);
        assert!(changes.is_empty());
        assert_eq!(tracker.active().next().map(|wall| wall.qty), Some(4_000));
        tracker.on_trade(66 * SEC, 18_340, 1_000);
        asks[0] -= 1_000;
        let changes = tracker.on_book(66 * SEC, &asks_from(18_340, &asks), &bids);
        assert!(matches!(changes.as_slice(), [FreshWallChange::Changed(wall)] if wall.qty == 3_000 && wall.peak_qty == 4_000));
    }

    #[test]
    fn a_wall_ends_when_most_of_it_disappears() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let mut asks = flat(500);
        asks[4] += 6_000;
        assert_eq!(appeared(&run(&mut tracker, 60, 65, &asks_from(18_340, &asks), &bids)).len(), 1);
        let changes = tracker.on_book(65 * SEC, &asks_from(18_340, &flat(500)), &bids);
        let gone = ended(&changes);
        assert_eq!(gone.len(), 1);
        assert_eq!(gone[0].qty, 0);
        assert_eq!(gone[0].peak_qty, 6_000);
        assert_eq!(tracker.active().count(), 0);
    }

    #[test]
    fn added_quantity_on_a_live_wall_is_reported_as_a_change() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let mut asks = flat(500);
        asks[4] += 4_000;
        run(&mut tracker, 60, 65, &asks_from(18_340, &asks), &bids);
        asks[4] += 2_000;
        let changes = tracker.on_book(65 * SEC, &asks_from(18_340, &asks), &bids);
        assert!(matches!(changes.as_slice(), [FreshWallChange::Changed(wall)] if wall.qty == 6_000 && wall.peak_qty == 6_000));
    }

    #[test]
    fn small_scattered_additions_do_not_form_a_wall() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let changes = run(&mut tracker, 60, 120, &asks_from(18_340, &flat(800)), &bids);
        assert!(appeared(&changes).is_empty());
    }

    #[test]
    fn fast_trading_makes_the_same_quantity_too_small_to_be_a_wall() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        for sec in 0..60 {
            tracker.on_trade(sec * SEC, 18_340, 20_000);
            tracker.on_book(sec * SEC, &asks_from(18_340, &flat(500)), &bids);
        }
        let mut asks = flat(500);
        asks[4] += 6_000;
        let changes = run(&mut tracker, 60, 70, &asks_from(18_340, &asks), &bids);
        assert!(appeared(&changes).is_empty());
    }

    #[test]
    fn a_mostly_stale_hidden_addition_never_appears_as_an_empty_wall() {
        let mut tracker = FreshWallTracker::new(FreshWallConfig::default().with_window_ms(60 * SEC));
        run(&mut tracker, 0, 10, &asks_from(18_340, &flat(500)), &bids_from(18_330, &flat(500)));
        run(&mut tracker, 10, 200, &asks_from(18_280, &flat(500)), &bids_from(18_270, &flat(500)));
        let mut back = flat(500);
        back[4] += 8_000;
        let changes = run(&mut tracker, 200, 210, &asks_from(18_340, &back), &bids_from(18_330, &flat(500)));
        assert!(changes.is_empty(), "{changes:?}");
        assert_eq!(tracker.active().count(), 0);
    }

    #[test]
    fn an_emptied_side_at_a_price_limit_ends_its_walls() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let mut asks = flat(500);
        asks[4] += 6_000;
        assert_eq!(appeared(&run(&mut tracker, 60, 65, &asks_from(18_340, &asks), &bids)).len(), 1);
        let changes = tracker.on_book(65 * SEC, &[], &bids);
        let gone = ended(&changes);
        assert_eq!(gone.len(), 1);
        assert_eq!(gone[0].side, MicroSide::Ask);
        assert_eq!(tracker.active().count(), 0);
        let changes = run(&mut tracker, 66, 80, &asks_from(18_340, &asks), &bids);
        assert!(appeared(&changes).is_empty());
    }

    #[test]
    fn lots_with_different_wall_tags_are_never_merged() {
        let mut level = Level::default();
        level.lots.push(Lot { qty: 300, added: AddedAt::Between { from_ms: 0, to_ms: 0 }, wall: None });
        level.lots.push(Lot { qty: 5_000, added: AddedAt::Between { from_ms: 5 * SEC, to_ms: 5 * SEC }, wall: Some(1) });
        level.add(200, AddedAt::Between { from_ms: 20 * SEC, to_ms: 20 * SEC }, 2);
        assert_eq!(level.wall_qty(1), 5_000);
        assert_eq!(level.total(), 5_500);
        assert_eq!(level.lots.iter().filter(|lot| lot.wall.is_none()).map(|lot| lot.qty).sum::<u64>(), 500);
        level.lots.push(Lot { qty: 4_000, added: AddedAt::Between { from_ms: 30 * SEC, to_ms: 30 * SEC }, wall: Some(2) });
        level.add(100, AddedAt::Between { from_ms: 40 * SEC, to_ms: 40 * SEC }, 2);
        assert_eq!(level.wall_qty(1), 5_000);
        assert_eq!(level.wall_qty(2), 4_000);
        assert_eq!(level.total(), 9_600);
    }

    #[test]
    fn single_price_auction_ends_live_walls_and_clears_state() {
        let mut tracker = FreshWallTracker::default();
        let bids = bids_from(18_330, &flat(500));
        run(&mut tracker, 0, 60, &asks_from(18_340, &flat(500)), &bids);
        let mut asks = flat(500);
        asks[4] += 6_000;
        run(&mut tracker, 60, 65, &asks_from(18_340, &asks), &bids);
        let changes = tracker.on_book(65 * SEC, &asks_from(18_340, &[500, 500, 500]), &bids_from(18_330, &[500, 500]));
        assert_eq!(ended(&changes).len(), 1);
        let changes = run(&mut tracker, 66, 80, &asks_from(18_340, &asks), &bids);
        assert!(appeared(&changes).is_empty());
    }
}
