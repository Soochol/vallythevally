use std::collections::{BTreeSet, HashMap};

use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedClientMessage, FeedCloseReason, FeedRejectReason, FeedServerMessage, FeedVenue, Sequence, StreamKey, SymbolId};
use contract::ingest::{DemandKey, IngestEvent};

use crate::outbox::{Outbound, Outbox};
use crate::stream::Stream;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ConnId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HubConfig {
    pub max_subscriptions: usize,
    pub ring_frames: usize,
    pub recent_prints: usize,
    pub outbox_bytes: usize,
    pub slow_flushes: u32,
}

impl Default for HubConfig {
    fn default() -> Self {
        HubConfig { max_subscriptions: 200, ring_frames: 600, recent_prints: 500, outbox_bytes: 1024 * 1024, slow_flushes: 50 }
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
    conns: HashMap<ConnId, Conn>,
    demand: BTreeSet<DemandKey>,
    demand_changed: bool,
}

fn text(message: &FeedServerMessage) -> Outbound {
    Outbound::Text(serde_json::to_string(message).expect("제어 메시지는 늘 JSON이 된다"))
}

impl Hub {
    pub fn new(config: HubConfig) -> Hub {
        Hub { config, registry: Registry::default(), streams: HashMap::new(), conns: HashMap::new(), demand: BTreeSet::new(), demand_changed: false }
    }

    pub fn connections(&self) -> usize {
        self.conns.len()
    }

    pub fn connect(&mut self, id: ConnId, outbox: Outbox) {
        self.conns.insert(id, Conn { outbox, cursors: HashMap::new(), lagging: 0 });
    }

    pub fn disconnect(&mut self, id: ConnId) {
        if self.conns.remove(&id).is_some_and(|conn| !conn.cursors.is_empty()) {
            self.demand_changed = true;
        }
    }

    fn key(&mut self, channel: FeedChannel, venue: FeedVenue, symbol: &SymbolCode) -> StreamKey {
        StreamKey { channel, venue, symbol: self.registry.id(symbol) }
    }

    pub fn client_message(&mut self, id: ConnId, message: FeedClientMessage) {
        match message {
            FeedClientMessage::Subscribe { channel, venue, symbol, resume_after } => {
                let key = self.key(channel, venue, &symbol);
                let Some(conn) = self.conns.get_mut(&id) else { return };
                if !conn.cursors.contains_key(&key) && conn.cursors.len() >= self.config.max_subscriptions {
                    conn.outbox.push(text(&FeedServerMessage::Rejected { channel, venue, symbol, reason: FeedRejectReason::SubscriptionLimit }));
                    return;
                }
                let seq = self.streams.get(&key).map_or(Sequence(0), Stream::seq);
                let cursor = resume_after.filter(|after| *after <= seq);
                conn.cursors.insert(key, cursor);
                conn.outbox.push(text(&FeedServerMessage::Subscribed { channel, venue, symbol, symbol_id: key.symbol }));
                self.demand_changed = true;
            }
            FeedClientMessage::Unsubscribe { channel, venue, symbol } => {
                let key = self.key(channel, venue, &symbol);
                if let Some(conn) = self.conns.get_mut(&id)
                    && conn.cursors.remove(&key).is_some()
                {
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
                self.streams.entry(key).or_default().absorb(data);
            }
            IngestEvent::Source { key: demand, state } => {
                let key = self.key(demand.channel, demand.venue, &demand.symbol);
                let message = text(&FeedServerMessage::Source { symbol_id: key.symbol, channel: key.channel, venue: key.venue, state });
                for conn in self.conns.values().filter(|conn| conn.cursors.contains_key(&key)) {
                    conn.outbox.push(message.clone());
                }
            }
        }
    }

    pub fn flush(&mut self) -> Vec<ConnId> {
        let config = self.config;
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
                let Some(stream) = self.streams.get(key).filter(|stream| stream.has_data()) else { continue };
                let seq = stream.seq();
                let frames = match (*cursor, key.channel) {
                    (Some(at), _) if at == seq => continue,
                    (Some(at), FeedChannel::Trades) => stream.after(at).or_else(|| stream.snapshot(*key).map(|frame| vec![frame])),
                    (Some(_), FeedChannel::Book | FeedChannel::Quote) => stream.latest().map(|frame| vec![frame]),
                    (None, _) => stream.snapshot(*key).map(|frame| vec![frame]),
                };
                for frame in frames.into_iter().flatten() {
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

    pub fn take_demand(&mut self) -> Option<BTreeSet<DemandKey>> {
        if !std::mem::take(&mut self.demand_changed) {
            return None;
        }
        let demand: BTreeSet<DemandKey> = self
            .conns
            .values()
            .flat_map(|conn| conn.cursors.keys())
            .map(|key| DemandKey { symbol: self.registry.code(key.symbol).clone(), channel: key.channel, venue: key.venue })
            .collect();
        if demand == self.demand {
            return None;
        }
        self.demand = demand.clone();
        Some(demand)
    }
}
