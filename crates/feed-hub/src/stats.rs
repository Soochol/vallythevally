use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

use contract::ops::{OpsFeedLatency, OpsHubStatus, OpsTapStatus};

#[derive(Debug, Default)]
struct LatencyCounts {
    within_10_ms: AtomicU64,
    within_50_ms: AtomicU64,
    within_200_ms: AtomicU64,
    within_1000_ms: AtomicU64,
    slower: AtomicU64,
}

impl LatencyCounts {
    fn count(&self, elapsed_ms: u64) {
        let bucket = match elapsed_ms {
            0..=10 => &self.within_10_ms,
            11..=50 => &self.within_50_ms,
            51..=200 => &self.within_200_ms,
            201..=1000 => &self.within_1000_ms,
            _ => &self.slower,
        };
        bucket.fetch_add(1, Ordering::Relaxed);
    }

    fn status(&self) -> OpsFeedLatency {
        OpsFeedLatency {
            within_10_ms: self.within_10_ms.load(Ordering::Relaxed),
            within_50_ms: self.within_50_ms.load(Ordering::Relaxed),
            within_200_ms: self.within_200_ms.load(Ordering::Relaxed),
            within_1000_ms: self.within_1000_ms.load(Ordering::Relaxed),
            slower: self.slower.load(Ordering::Relaxed),
        }
    }
}

#[derive(Debug, Default)]
pub struct HubStats {
    whale_source: bool,
    connections: AtomicU32,
    batches: AtomicU64,
    frames_sent: AtomicU64,
    frames_dropped: AtomicU64,
    plan_loaded: AtomicBool,
    collected_symbols: AtomicU32,
    interrupted_streams: AtomicU32,
    received_to_queued: LatencyCounts,
    queued_to_written: LatencyCounts,
}

fn gauge(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

impl HubStats {
    pub(crate) fn new(whale_source: bool) -> HubStats {
        HubStats { whale_source, ..HubStats::default() }
    }

    pub(crate) fn set_connections(&self, count: usize) {
        self.connections.store(gauge(count), Ordering::Relaxed);
    }

    pub(crate) fn set_collected_symbols(&self, count: usize) {
        self.collected_symbols.store(gauge(count), Ordering::Relaxed);
        self.plan_loaded.store(true, Ordering::Relaxed);
    }

    pub(crate) fn set_interrupted_streams(&self, count: usize) {
        self.interrupted_streams.store(gauge(count), Ordering::Relaxed);
    }

    pub(crate) fn count_batch(&self, frames: u64) {
        if frames > 0 {
            self.batches.fetch_add(1, Ordering::Relaxed);
            self.frames_sent.fetch_add(frames, Ordering::Relaxed);
        }
    }

    pub(crate) fn count_dropped(&self, frames: u64) {
        if frames > 0 {
            self.frames_dropped.fetch_add(frames, Ordering::Relaxed);
        }
    }

    pub(crate) fn count_received_to_queued(&self, elapsed_ms: u64) {
        self.received_to_queued.count(elapsed_ms);
    }

    pub(crate) fn count_queued_to_written(&self, elapsed_ms: u64) {
        self.queued_to_written.count(elapsed_ms);
    }

    pub fn status(&self) -> OpsHubStatus {
        OpsHubStatus {
            connections: self.connections.load(Ordering::Relaxed),
            batches: self.batches.load(Ordering::Relaxed),
            frames_sent: self.frames_sent.load(Ordering::Relaxed),
            frames_dropped: self.frames_dropped.load(Ordering::Relaxed),
            tap: OpsTapStatus {
                plan_loaded: self.plan_loaded.load(Ordering::Relaxed),
                collected_symbols: self.collected_symbols.load(Ordering::Relaxed),
                interrupted_streams: self.interrupted_streams.load(Ordering::Relaxed),
            },
            whale_source: self.whale_source,
            received_to_queued: self.received_to_queued.status(),
            queued_to_written: self.queued_to_written.status(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::sync::Arc;

    use contract::SymbolCode;
    use contract::feed::{AfterHoursState, FeedChannel, FeedClientMessage, FeedVenue, PrintVenue, SourceState, TradePrint, TradeSide};
    use contract::ingest::{DemandKey, IngestEvent, MarketData};
    use contract::ticket::AccountId;

    use super::*;
    use crate::{ConnId, Hub, HubConfig, Outbound, Outbox};

    const SYMBOL: &str = "005930";

    fn code() -> SymbolCode {
        SymbolCode::parse(SYMBOL).unwrap()
    }

    fn subscribed(config: HubConfig, channel: FeedChannel) -> (Hub, Outbox) {
        let mut hub = Hub::new(config);
        let outbox = Outbox::default();
        hub.connect(ConnId(1), AccountId::from_bytes([1; 16]), outbox.clone());
        hub.client_message(ConnId(1), FeedClientMessage::Subscribe { channel, venue: FeedVenue::Combined, symbol: code(), resume_after: None, resume_epoch: None });
        sent_frames(&outbox);
        (hub, outbox)
    }

    fn sent_frames(outbox: &Outbox) -> u64 {
        std::iter::from_fn(|| outbox.pop()).filter(|item| matches!(item, Outbound::Binary(_))).count() as u64
    }

    fn trade(n: u32) -> IngestEvent {
        let print = TradePrint { at_ms: i64::from(n), price: 70_000 + n, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None };
        IngestEvent::Data { data: MarketData::Trades { symbol: code(), venue: FeedVenue::Combined, prints: vec![print] } }
    }

    fn after_hours(n: u64) -> IngestEvent {
        IngestEvent::Data { data: MarketData::AfterHours { symbol: code(), state: AfterHoursState { at_ms: 0, total_ask: n, total_bid: n } } }
    }

    #[test]
    fn synthetic_frames_are_counted_as_they_are_sent() {
        let (mut hub, outbox) = subscribed(HubConfig { whales_enabled: true, ..HubConfig::default() }, FeedChannel::Trades);
        let mut received = 0;
        for n in 1..=7 {
            hub.ingest(trade(n));
            hub.flush();
            received += sent_frames(&outbox);
        }
        hub.flush();
        let status = hub.stats().status();
        assert_eq!(received, 7);
        assert_eq!((status.connections, status.batches, status.frames_sent, status.frames_dropped, status.whale_source), (1, 7, 7, 0, true));
        hub.disconnect(ConnId(1));
        assert_eq!(hub.stats().status().connections, 0);
    }

    fn dropped_while_lagging(config: HubConfig, channel: FeedChannel, event: impl Fn(u32) -> IngestEvent) -> (u64, u64) {
        let (mut hub, outbox) = subscribed(HubConfig { outbox_bytes: 1, slow_flushes: 100, ..config }, channel);
        for n in 1..=4 {
            hub.ingest(event(n));
            hub.flush();
        }
        sent_frames(&outbox);
        hub.ingest(event(5));
        hub.flush();
        let status = hub.stats().status();
        (status.frames_sent, status.frames_dropped)
    }

    #[test]
    fn frames_a_lagging_connection_never_gets_are_counted_as_dropped() {
        assert_eq!(dropped_while_lagging(HubConfig::default(), FeedChannel::AfterHours, |n| after_hours(u64::from(n))), (2, 3));
        assert_eq!(dropped_while_lagging(HubConfig::default(), FeedChannel::Trades, trade), (5, 0));
        assert_eq!(dropped_while_lagging(HubConfig { ring_frames: 2, ..HubConfig::default() }, FeedChannel::Trades, trade), (2, 4));
    }

    #[test]
    fn a_frame_counts_once_by_how_long_it_took_to_reach_the_outboxes() {
        let (mut hub, _outbox) = subscribed(HubConfig::default(), FeedChannel::Trades);
        for received_at_ms in [10_000, 9_950, 9_800, 9_000, 8_999, 10_005] {
            hub.ingest(trade(1));
            hub.ingest(IngestEvent::FrameEnd { received_at_ms });
        }
        hub.flush_ready();
        hub.count_queued_frames(10_000);
        hub.count_queued_frames(99_000);
        assert_eq!(hub.stats().status().received_to_queued, OpsFeedLatency { within_10_ms: 2, within_50_ms: 1, within_200_ms: 1, within_1000_ms: 1, slower: 1 });
    }

    #[test]
    fn the_collection_plan_and_interrupted_streams_are_reported() {
        let mut hub = Hub::new(HubConfig::default());
        assert_eq!(hub.stats().status().tap, OpsTapStatus { plan_loaded: false, collected_symbols: 0, interrupted_streams: 0 });
        hub.set_collected(Arc::new(HashSet::from([code()])));
        let key = DemandKey { symbol: code(), channel: FeedChannel::Trades, venue: FeedVenue::Combined };
        hub.ingest(IngestEvent::Source { key: key.clone(), state: SourceState::Interrupted });
        assert_eq!(hub.stats().status().tap, OpsTapStatus { plan_loaded: true, collected_symbols: 1, interrupted_streams: 1 });
        hub.ingest(IngestEvent::Source { key, state: SourceState::Restored });
        assert_eq!(hub.stats().status().tap.interrupted_streams, 0);
    }
}
