use std::collections::hash_map::Entry;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use contract::SymbolCode;
pub use contract::feed::is_supported_stream;
use contract::feed::{FeedChannel, FeedClientMessage, FeedCloseReason, FeedRejectReason, FeedServerMessage, FeedVenue, Sequence, SourceState, StreamKey, SymbolId};
use contract::ingest::{DemandKey, IngestEvent};
use contract::ticket::AccountId;
use feed_ingest::tap::{MAX_LOG_ITEMS, format_bounded_list};

use crate::outbox::{Outbound, Outbox};
use crate::quota::{DEFAULT_ACCOUNT_SYMBOLS, DEFAULT_VISITOR_SYMBOLS, QuotaOwner, Subscriber, SymbolQuota, counts_toward_quota, opens_to_visitors};
use crate::stats::HubStats;
use crate::stream::{Delivery, Stream};

pub const MAX_EPOCH: u64 = (1 << 53) - 1;
pub const DEFAULT_MAX_SUBSCRIPTIONS: usize = 600;
pub const MAX_NON_STOCK_SUBSCRIPTIONS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ConnId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HubConfig {
    pub max_subscriptions: usize,
    pub account_symbols: usize,
    pub visitor_symbols: usize,
    pub ring_frames: usize,
    pub recent_prints: usize,
    pub outbox_bytes: usize,
    pub slow_flushes: u32,
    pub idle_flushes: u32,
    pub epoch_seed: u64,
    pub whales_enabled: bool,
}

impl Default for HubConfig {
    fn default() -> Self {
        HubConfig { max_subscriptions: DEFAULT_MAX_SUBSCRIPTIONS, account_symbols: DEFAULT_ACCOUNT_SYMBOLS, visitor_symbols: DEFAULT_VISITOR_SYMBOLS, ring_frames: 600, recent_prints: 500, outbox_bytes: 1024 * 1024, slow_flushes: 50, idle_flushes: 300, epoch_seed: 0, whales_enabled: false }
    }
}

#[derive(Debug, Default)]
struct Registry {
    ids: HashMap<SymbolCode, SymbolId>,
    codes: Vec<SymbolCode>,
}

impl Registry {
    fn id(&mut self, code: &SymbolCode) -> SymbolId {
        if let Some(id) = self.ids.get(code) {
            return *id;
        }
        let id = SymbolId(u32::try_from(self.codes.len()).expect("종목 번호는 u32 안이다"));
        self.ids.insert(code.clone(), id);
        self.codes.push(code.clone());
        id
    }

    fn find(&self, code: &SymbolCode) -> Option<SymbolId> {
        self.ids.get(code).copied()
    }

    fn code(&self, id: SymbolId) -> &SymbolCode {
        &self.codes[id.0 as usize]
    }
}

struct Conn {
    quota_owner: QuotaOwner,
    outbox: Outbox,
    cursors: HashMap<StreamKey, Option<Sequence>>,
    stock_cursors: usize,
    non_stock_cursors: usize,
    lagging: u32,
}

impl Conn {
    fn insert_cursor(&mut self, key: StreamKey, cursor: Option<Sequence>) -> bool {
        let Entry::Vacant(entry) = self.cursors.entry(key) else { return false };
        entry.insert(cursor);
        if counts_toward_quota(key.channel) {
            self.stock_cursors += 1;
        } else {
            self.non_stock_cursors += 1;
        }
        true
    }

    fn remove_cursor(&mut self, key: &StreamKey) -> bool {
        if self.cursors.remove(key).is_none() {
            return false;
        }
        if counts_toward_quota(key.channel) {
            self.stock_cursors -= 1;
        } else {
            self.non_stock_cursors -= 1;
        }
        true
    }
}

pub struct Hub {
    config: HubConfig,
    registry: Registry,
    streams: HashMap<StreamKey, Stream>,
    sources: HashMap<StreamKey, SourceState>,
    conns: HashMap<ConnId, Conn>,
    demand: BTreeSet<DemandKey>,
    demand_changed: bool,
    streams_made: u64,
    quota: SymbolQuota,
    collected: Option<Arc<HashSet<SymbolCode>>>,
    stats: Arc<HubStats>,
    resync_log: RingResyncBatch,
    resync_flushes: u32,
    changed: HashSet<StreamKey>,
    joined: Vec<(ConnId, StreamKey)>,
    frames_received_at_ms: Vec<i64>,
}

const RESYNC_LOG_FLUSHES: u32 = 10;

#[derive(Default)]
struct RingResyncBatch {
    count: usize,
    dropped: u64,
    symbols: BTreeSet<SymbolCode>,
    channels: BTreeSet<FeedChannel>,
}

impl RingResyncBatch {
    fn record(&mut self, symbol: SymbolCode, channel: FeedChannel, missed: u64) {
        self.count += 1;
        self.dropped += missed;
        self.symbols.insert(symbol);
        self.channels.insert(channel);
    }

    fn flush(&mut self) {
        if self.count == 0 {
            return;
        }
        let symbols = format_bounded_list(self.symbols.iter().map(SymbolCode::as_str), MAX_LOG_ITEMS);
        let channels = format_bounded_list(self.channels.iter().map(|channel| channel.as_str()), FeedChannel::ALL.len());
        tracing::info!(
            symbol = %symbols,
            channel = %channels,
            count = self.count,
            dropped = self.dropped,
            "링 버퍼 초과로 스냅샷을 다시 보냈다"
        );
        self.count = 0;
        self.dropped = 0;
        self.symbols.clear();
        self.channels.clear();
    }
}

impl Drop for Hub {
    fn drop(&mut self) {
        self.resync_log.flush();
    }
}

fn text(message: &FeedServerMessage) -> Outbound {
    Outbound::Text(serde_json::to_string(message).expect("제어 메시지는 늘 JSON이 된다"))
}

#[derive(Default)]
struct Delivered {
    sent: u64,
    dropped: u64,
    held_snapshots: Vec<StreamKey>,
}

fn symbol_limit(symbols: usize) -> Outbound {
    text(&FeedServerMessage::SymbolLimit { symbols: u32::try_from(symbols).unwrap_or(u32::MAX) })
}

fn deliver(outbox: &Outbox, key: StreamKey, cursor: &mut Option<Sequence>, stream: &mut Stream, registry: &Registry, resync_log: &mut RingResyncBatch, delivered: &mut Delivered) {
    let seq = stream.seq();
    let frames = match (*cursor, stream.delivery()) {
        (Some(at), _) if at == seq => return,
        (Some(at), Delivery::Ring) => stream.after(at).unwrap_or_else(|| {
            let missed = seq.0 - at.0;
            delivered.dropped += missed;
            resync_log.record(registry.code(key.symbol).clone(), key.channel, missed);
            stream.snapshot(key, &mut delivered.held_snapshots)
        }),
        (Some(at), Delivery::Latest) => {
            delivered.dropped += seq.0 - at.0 - 1;
            stream.latest().into_iter().collect()
        }
        (None, _) => stream.snapshot(key, &mut delivered.held_snapshots),
    };
    delivered.sent += frames.len() as u64;
    for frame in frames {
        outbox.push(Outbound::Binary(frame));
    }
    *cursor = Some(seq);
}

impl Hub {
    pub fn new(config: HubConfig) -> Hub {
        Hub {
            config,
            registry: Registry::default(),
            streams: HashMap::new(),
            sources: HashMap::new(),
            conns: HashMap::new(),
            demand: BTreeSet::new(),
            demand_changed: false,
            streams_made: 0,
            quota: SymbolQuota::new(config.account_symbols, config.visitor_symbols),
            collected: None,
            stats: Arc::new(HubStats::new(config.whales_enabled)),
            resync_log: RingResyncBatch::default(),
            resync_flushes: 0,
            changed: HashSet::new(),
            joined: Vec::new(),
            frames_received_at_ms: Vec::new(),
        }
    }

    pub fn stats(&self) -> Arc<HubStats> {
        self.stats.clone()
    }

    pub fn connections(&self) -> usize {
        self.conns.len()
    }

    pub fn connect(&mut self, id: ConnId, subscriber: impl Into<Subscriber>, outbox: Outbox) {
        let quota_owner = QuotaOwner::of(subscriber.into(), id);
        if matches!(quota_owner, QuotaOwner::VisitorConnection(_)) {
            outbox.push(symbol_limit(self.quota.visitor_limit()));
        }
        self.conns.insert(id, Conn { quota_owner, outbox, cursors: HashMap::new(), stock_cursors: 0, non_stock_cursors: 0, lagging: 0 });
        self.stats.set_connections(self.conns.len());
    }

    pub fn set_visitor_symbols(&mut self, symbols: usize) {
        if !self.quota.set_visitor_limit(symbols) {
            return;
        }
        let message = symbol_limit(symbols);
        for conn in self.conns.values().filter(|conn| matches!(conn.quota_owner, QuotaOwner::VisitorConnection(_))) {
            conn.outbox.push(message.clone());
        }
    }

    pub fn account_symbols(&self, account: AccountId) -> usize {
        self.quota.symbols(QuotaOwner::Account(account))
    }

    pub fn set_collected(&mut self, collected: Arc<HashSet<SymbolCode>>) {
        let registry = &self.registry;
        let outside = |key: &StreamKey| counts_toward_quota(key.channel) && !collected.contains(registry.code(key.symbol));
        for conn in self.conns.values_mut() {
            let dropped: Vec<StreamKey> = conn.cursors.keys().filter(|key| outside(key)).copied().collect();
            for key in dropped {
                conn.remove_cursor(&key);
                if let Some(stream) = self.streams.get_mut(&key) {
                    stream.unwatch();
                }
                self.quota.release(conn.quota_owner, key.symbol);
                conn.outbox.push(text(&FeedServerMessage::Rejected { channel: key.channel, venue: key.venue, symbol: registry.code(key.symbol).clone(), reason: FeedRejectReason::NotCollected }));
                self.demand_changed = true;
            }
        }
        self.stats.set_collected_symbols(collected.len());
        self.collected = Some(collected);
    }

    pub fn disconnect(&mut self, id: ConnId) {
        let Some(conn) = self.conns.remove(&id) else { return };
        self.stats.set_connections(self.conns.len());
        for key in conn.cursors.keys() {
            if let Some(stream) = self.streams.get_mut(key) {
                stream.unwatch();
            }
            if counts_toward_quota(key.channel) {
                self.quota.release(conn.quota_owner, key.symbol);
            }
        }
        if !conn.cursors.is_empty() {
            self.demand_changed = true;
        }
    }

    fn key(&mut self, channel: FeedChannel, venue: FeedVenue, symbol: &SymbolCode) -> StreamKey {
        StreamKey { channel, venue, symbol: self.registry.id(symbol) }
    }

    fn stream(&mut self, key: StreamKey) -> &mut Stream {
        let seed = self.config.epoch_seed;
        let made = &mut self.streams_made;
        self.streams.entry(key).or_insert_with(|| {
            *made += 1;
            Stream::new(key.channel, seed.wrapping_add(*made) & MAX_EPOCH)
        })
    }

    pub fn client_message(&mut self, id: ConnId, message: FeedClientMessage) {
        match message {
            FeedClientMessage::Subscribe { channel, venue, symbol, resume_after, resume_epoch } => {
                let Some(conn) = self.conns.get(&id) else { return };
                let owner = conn.quota_owner;
                let closed_to_visitor = matches!(owner, QuotaOwner::VisitorConnection(_)) && !opens_to_visitors(channel);
                let whales_off = channel == FeedChannel::Whales && !self.config.whales_enabled;
                if !is_supported_stream(channel, venue, &symbol) || closed_to_visitor || whales_off {
                    conn.outbox.push(text(&FeedServerMessage::Rejected { channel, venue, symbol, reason: FeedRejectReason::UnsupportedStream }));
                    return;
                }
                let counted = counts_toward_quota(channel);
                if counted && self.collected.as_ref().is_some_and(|collected| !collected.contains(&symbol)) {
                    conn.outbox.push(text(&FeedServerMessage::Rejected { channel, venue, symbol, reason: FeedRejectReason::NotCollected }));
                    return;
                }
                let known_symbol = self.registry.find(&symbol);
                let known = known_symbol.map(|symbol| StreamKey { channel, venue, symbol });
                let already = known.is_some_and(|key| conn.cursors.contains_key(&key));
                let over_quota = counted && !already && self.quota.refuses(owner, known_symbol);
                let over_conn_limit = !already && if counted { conn.stock_cursors >= self.config.max_subscriptions } else { conn.non_stock_cursors >= MAX_NON_STOCK_SUBSCRIPTIONS };
                if over_quota || over_conn_limit {
                    conn.outbox.push(text(&FeedServerMessage::Rejected { channel, venue, symbol, reason: FeedRejectReason::SubscriptionLimit }));
                    return;
                }
                let key = self.key(channel, venue, &symbol);
                let stream = self.stream(key);
                let (epoch, seq) = (stream.epoch(), stream.seq());
                let cursor = resume_after.filter(|after| resume_epoch == Some(epoch) && *after <= seq);
                let Some(conn) = self.conns.get_mut(&id) else { return };
                if conn.insert_cursor(key, cursor) {
                    if let Some(stream) = self.streams.get_mut(&key) {
                        stream.watch();
                    }
                    self.joined.push((id, key));
                    if counted {
                        self.quota.acquire(owner, key.symbol);
                    }
                    self.demand_changed = true;
                }
                conn.outbox.push(text(&FeedServerMessage::Subscribed { channel, venue, symbol, symbol_id: key.symbol, epoch }));
                if let Some(state) = self.sources.get(&key) {
                    conn.outbox.push(text(&FeedServerMessage::Source { symbol_id: key.symbol, channel, venue, state: *state }));
                }
            }
            FeedClientMessage::Unsubscribe { channel, venue, symbol } => {
                let Some(symbol) = self.registry.find(&symbol) else { return };
                let key = StreamKey { channel, venue, symbol };
                if let Some(conn) = self.conns.get_mut(&id)
                    && conn.remove_cursor(&key)
                {
                    if let Some(stream) = self.streams.get_mut(&key) {
                        stream.unwatch();
                    }
                    if counts_toward_quota(channel) {
                        self.quota.release(conn.quota_owner, key.symbol);
                    }
                    self.demand_changed = true;
                }
            }
        }
    }

    pub fn ingest(&mut self, event: IngestEvent) {
        match event {
            IngestEvent::Data { data } => {
                let demand = data.key();
                let key = self.key(demand.channel, demand.venue, &demand.symbol);
                self.stream(key).absorb(data);
                self.changed.insert(key);
            }
            IngestEvent::FrameEnd { received_at_ms } => self.frames_received_at_ms.push(received_at_ms),
            IngestEvent::Source { key: demand, state } => {
                let key = self.key(demand.channel, demand.venue, &demand.symbol);
                if key.channel == FeedChannel::Whales || state == SourceState::Interrupted {
                    self.sources.insert(key, state);
                } else {
                    self.sources.remove(&key);
                }
                self.stats.set_interrupted_streams(self.sources.values().filter(|state| **state == SourceState::Interrupted).count());
                let message = text(&FeedServerMessage::Source { symbol_id: key.symbol, channel: key.channel, venue: key.venue, state });
                for conn in self.conns.values().filter(|conn| conn.cursors.contains_key(&key)) {
                    conn.outbox.push(message.clone());
                }
            }
        }
    }

    pub fn count_queued_frames(&mut self, now_ms: i64) {
        for received_at_ms in self.frames_received_at_ms.drain(..) {
            self.stats.count_received_to_queued(u64::try_from(now_ms.saturating_sub(received_at_ms)).unwrap_or(0));
        }
    }

    pub fn flush_ready(&mut self) {
        if self.changed.is_empty() && self.joined.is_empty() {
            return;
        }
        let config = self.config;
        let mut sealed = Vec::new();
        for key in std::mem::take(&mut self.changed) {
            if let Some(stream) = self.streams.get_mut(&key)
                && stream.seal(key, config.ring_frames, config.recent_prints)
            {
                sealed.push(key);
            }
        }
        let joined = std::mem::take(&mut self.joined);
        let mut delivered = Delivered::default();
        let registry = &self.registry;
        let resync_log = &mut self.resync_log;
        if !sealed.is_empty() {
            for conn in self.conns.values_mut().filter(|conn| conn.outbox.bytes() < config.outbox_bytes) {
                for key in &sealed {
                    let (Some(cursor), Some(stream)) = (conn.cursors.get_mut(key), self.streams.get_mut(key)) else { continue };
                    deliver(&conn.outbox, *key, cursor, stream, registry, resync_log, &mut delivered);
                }
            }
        }
        for (id, key) in joined {
            let Some(conn) = self.conns.get_mut(&id).filter(|conn| conn.outbox.bytes() < config.outbox_bytes) else { continue };
            let (Some(cursor), Some(stream)) = (conn.cursors.get_mut(&key), self.streams.get_mut(&key).filter(|stream| stream.has_data())) else { continue };
            deliver(&conn.outbox, key, cursor, stream, registry, resync_log, &mut delivered);
        }
        self.finish_batch(delivered);
    }

    pub fn flush(&mut self) -> Vec<ConnId> {
        let config = self.config;
        self.changed.clear();
        self.joined.clear();
        self.streams.retain(|key, stream| matches!(key.channel, FeedChannel::Vi | FeedChannel::Whales) || stream.idle() <= config.idle_flushes);
        for (key, stream) in &mut self.streams {
            stream.seal(*key, config.ring_frames, config.recent_prints);
        }
        let mut slow = Vec::new();
        let mut delivered = Delivered::default();
        let registry = &self.registry;
        let resync_log = &mut self.resync_log;
        for (id, conn) in &mut self.conns {
            if conn.outbox.bytes() >= config.outbox_bytes {
                conn.lagging += 1;
                if conn.lagging > config.slow_flushes {
                    conn.outbox.push(Outbound::Close(FeedCloseReason::SlowConsumer));
                    slow.push(*id);
                }
                continue;
            }
            conn.lagging = 0;
            for (key, cursor) in &mut conn.cursors {
                let Some(stream) = self.streams.get_mut(key).filter(|stream| stream.has_data()) else { continue };
                deliver(&conn.outbox, *key, cursor, stream, registry, resync_log, &mut delivered);
            }
        }
        if self.resync_log.count > 0 {
            self.resync_flushes += 1;
            if self.resync_flushes >= RESYNC_LOG_FLUSHES {
                self.resync_log.flush();
                self.resync_flushes = 0;
            }
        } else {
            self.resync_flushes = 0;
        }
        self.finish_batch(delivered);
        for id in &slow {
            self.disconnect(*id);
        }
        slow
    }

    fn finish_batch(&mut self, delivered: Delivered) {
        for key in delivered.held_snapshots {
            if let Some(stream) = self.streams.get_mut(&key) {
                stream.release_snapshot();
            }
        }
        self.stats.count_batch(delivered.sent);
        self.stats.count_dropped(delivered.dropped);
    }

    pub fn pending_demand(&mut self) -> Option<BTreeSet<DemandKey>> {
        if !self.demand_changed {
            return None;
        }
        let demand: BTreeSet<DemandKey> = self
            .conns
            .values()
            .flat_map(|conn| conn.cursors.keys())
            .filter(|key| key.channel != FeedChannel::Whales)
            .map(|key| DemandKey { symbol: self.registry.code(key.symbol).clone(), channel: key.channel, venue: key.venue })
            .collect();
        if demand == self.demand {
            self.demand_changed = false;
            return None;
        }
        Some(demand)
    }

    pub fn demand_delivered(&mut self, demand: BTreeSet<DemandKey>) {
        self.demand = demand;
        self.demand_changed = false;
    }

    pub fn streams(&self) -> usize {
        self.streams.len()
    }

    pub fn snapshot_encodes(&self, channel: FeedChannel, venue: FeedVenue, symbol: &SymbolCode) -> u64 {
        let Some(symbol) = self.registry.find(symbol) else { return 0 };
        self.streams.get(&StreamKey { channel, venue, symbol }).map_or(0, Stream::snapshot_encodes)
    }
}
