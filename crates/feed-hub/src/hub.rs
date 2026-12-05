use std::collections::{BTreeMap, HashMap};

use contract::SymbolCode;
pub use contract::feed::is_supported_stream;
use contract::feed::{FeedChannel, FeedClientMessage, FeedCloseReason, FeedRejectReason, FeedServerMessage, FeedVenue, Sequence, SourceState, StreamKey, SymbolId};
use contract::ingest::{DemandKey, IngestEvent};

use crate::outbox::{Outbound, Outbox};
use crate::stream::{Delivery, Stream};

pub const MAX_EPOCH: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ConnId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HubConfig {
    pub max_subscriptions: usize,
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
        HubConfig { max_subscriptions: 200, ring_frames: 600, recent_prints: 500, outbox_bytes: 1024 * 1024, slow_flushes: 50, idle_flushes: 300, epoch_seed: 0, whales_enabled: false }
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
    outbox: Outbox,
    cursors: HashMap<StreamKey, Option<Sequence>>,
    lagging: u32,
}

pub struct Hub {
    config: HubConfig,
    registry: Registry,
    streams: HashMap<StreamKey, Stream>,
    sources: HashMap<StreamKey, SourceState>,
    conns: HashMap<ConnId, Conn>,
    demand: BTreeMap<DemandKey, u32>,
    demand_changed: bool,
    streams_made: u64,
}

fn text(message: &FeedServerMessage) -> Outbound {
    Outbound::Text(serde_json::to_string(message).expect("제어 메시지는 늘 JSON이 된다"))
}

impl Hub {
    pub fn new(config: HubConfig) -> Hub {
        Hub { config, registry: Registry::default(), streams: HashMap::new(), sources: HashMap::new(), conns: HashMap::new(), demand: BTreeMap::new(), demand_changed: false, streams_made: 0 }
    }

    pub fn connections(&self) -> usize {
        self.conns.len()
    }

    pub fn connect(&mut self, id: ConnId, outbox: Outbox) {
        self.conns.insert(id, Conn { outbox, cursors: HashMap::new(), lagging: 0 });
    }

    pub fn disconnect(&mut self, id: ConnId) {
        let Some(conn) = self.conns.remove(&id) else { return };
        for key in conn.cursors.keys() {
            if let Some(stream) = self.streams.get_mut(key) {
                stream.unwatch();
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
                if !is_supported_stream(channel, venue, &symbol) || (channel == FeedChannel::Whales && !self.config.whales_enabled) {
                    conn.outbox.push(text(&FeedServerMessage::Rejected { channel, venue, symbol, reason: FeedRejectReason::UnsupportedStream }));
                    return;
                }
                let known = self.registry.find(&symbol).map(|symbol| StreamKey { channel, venue, symbol });
                let already = known.is_some_and(|key| conn.cursors.contains_key(&key));
                if !already && conn.cursors.len() >= self.config.max_subscriptions {
                    conn.outbox.push(text(&FeedServerMessage::Rejected { channel, venue, symbol, reason: FeedRejectReason::SubscriptionLimit }));
                    return;
                }
                let key = self.key(channel, venue, &symbol);
                let stream = self.stream(key);
                let (epoch, seq) = (stream.epoch(), stream.seq());
                let cursor = resume_after.filter(|after| resume_epoch == Some(epoch) && *after <= seq);
                let Some(conn) = self.conns.get_mut(&id) else { return };
                if conn.cursors.insert(key, cursor).is_none()
                    && let Some(stream) = self.streams.get_mut(&key)
                {
                    stream.watch();
                }
                conn.outbox.push(text(&FeedServerMessage::Subscribed { channel, venue, symbol, symbol_id: key.symbol, epoch }));
                if let Some(state) = self.sources.get(&key) {
                    conn.outbox.push(text(&FeedServerMessage::Source { symbol_id: key.symbol, channel, venue, state: *state }));
                }
                self.demand_changed = true;
            }
            FeedClientMessage::Unsubscribe { channel, venue, symbol } => {
                let Some(symbol) = self.registry.find(&symbol) else { return };
                let key = StreamKey { channel, venue, symbol };
                if let Some(conn) = self.conns.get_mut(&id)
                    && conn.cursors.remove(&key).is_some()
                {
                    if let Some(stream) = self.streams.get_mut(&key) {
                        stream.unwatch();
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
            }
            IngestEvent::Source { key: demand, state } => {
                let key = self.key(demand.channel, demand.venue, &demand.symbol);
                if key.channel == FeedChannel::Whales || state == SourceState::Secondary {
                    self.sources.insert(key, state);
                } else {
                    self.sources.remove(&key);
                }
                let message = text(&FeedServerMessage::Source { symbol_id: key.symbol, channel: key.channel, venue: key.venue, state });
                for conn in self.conns.values().filter(|conn| conn.cursors.contains_key(&key)) {
                    conn.outbox.push(message.clone());
                }
            }
        }
    }

    pub fn flush(&mut self) -> Vec<ConnId> {
        let config = self.config;
        self.streams.retain(|key, stream| matches!(key.channel, FeedChannel::Vi | FeedChannel::Whales) || stream.idle() <= config.idle_flushes);
        let streams = &self.streams;
        self.sources.retain(|key, _| key.channel == FeedChannel::Whales || streams.contains_key(key));
        for (key, stream) in &mut self.streams {
            stream.seal(*key, config.ring_frames, config.recent_prints);
        }
        let mut slow = Vec::new();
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
                let seq = stream.seq();
                let frames = match (*cursor, stream.delivery()) {
                    (Some(at), _) if at == seq => continue,
                    (Some(at), Delivery::Ring) => stream.after(at).unwrap_or_else(|| stream.snapshot(*key)),
                    (Some(_), Delivery::Latest) => stream.latest().into_iter().collect(),
                    (None, _) => stream.snapshot(*key),
                };
                for frame in frames {
                    conn.outbox.push(Outbound::Binary(frame));
                }
                *cursor = Some(seq);
            }
        }
        for id in &slow {
            self.disconnect(*id);
        }
        slow
    }

    pub fn pending_demand(&mut self) -> Option<BTreeMap<DemandKey, u32>> {
        if !self.demand_changed {
            return None;
        }
        let mut demand: BTreeMap<DemandKey, u32> = BTreeMap::new();
        for key in self.conns.values().flat_map(|conn| conn.cursors.keys()).filter(|key| key.channel != FeedChannel::Whales) {
            *demand.entry(DemandKey { symbol: self.registry.code(key.symbol).clone(), channel: key.channel, venue: key.venue }).or_default() += 1;
        }
        if demand == self.demand {
            self.demand_changed = false;
            return None;
        }
        Some(demand)
    }

    pub fn demand_delivered(&mut self, demand: BTreeMap<DemandKey, u32>) {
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
