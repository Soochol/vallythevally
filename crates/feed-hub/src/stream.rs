use std::collections::{BTreeMap, VecDeque};

use axum::body::Bytes;
use contract::feed::{
    AfterHoursState, BookState, BrokersState, FeedBody, FeedChannel, FeedFrame, FrameKind, IndexState, MAX_MINUTE_BARS, MAX_PROGRAM_ROWS_PER_FRAME, MAX_TRADES_PER_FRAME, MAX_VI_ROWS_PER_FRAME,
    MinuteBar, MinuteBars, ProgramRow, QuoteState, Sequence, StreamKey, TradePrint, ViFrame, ViMarket, ViRow,
};
use contract::ingest::MarketData;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Ring,
    Latest,
}

#[derive(Debug)]
struct AppendBuffer<T> {
    pending: Vec<T>,
    recent: VecDeque<T>,
}

impl<T> Default for AppendBuffer<T> {
    fn default() -> Self {
        AppendBuffer { pending: Vec::new(), recent: VecDeque::new() }
    }
}

impl<T: Copy> AppendBuffer<T> {
    fn push(&mut self, items: Vec<T>) {
        self.pending.extend(items);
    }

    fn seal(&mut self, max_per_frame: usize, recent_limit: usize) -> Vec<Vec<T>> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let items = std::mem::take(&mut self.pending);
        let chunks = items.chunks(max_per_frame).map(<[T]>::to_vec).collect();
        self.recent.extend(items);
        while self.recent.len() > recent_limit {
            self.recent.pop_front();
        }
        chunks
    }

    fn snapshot(&self, max_per_frame: usize) -> Vec<T> {
        self.recent.iter().rev().take(max_per_frame).rev().copied().collect()
    }
}

#[derive(Debug)]
enum AppendState {
    Trades(AppendBuffer<TradePrint>),
    Program(AppendBuffer<ProgramRow>),
}

#[derive(Debug, Clone)]
enum LatestValue {
    Book(BookState),
    Quote(QuoteState),
    Index(IndexState),
    Brokers(BrokersState),
    AfterHours(AfterHoursState),
}

impl LatestValue {
    fn into_body(self) -> FeedBody {
        match self {
            LatestValue::Book(state) => FeedBody::Book(state),
            LatestValue::Quote(state) => FeedBody::Quote(state),
            LatestValue::Index(state) => FeedBody::Index(state),
            LatestValue::Brokers(state) => FeedBody::Brokers(state),
            LatestValue::AfterHours(state) => FeedBody::AfterHours(state),
        }
    }
}

#[derive(Debug)]
enum StreamState {
    Append(AppendState),
    Latest {
        value: Option<LatestValue>,
        pending: bool,
    },
    Bars {
        bars: BTreeMap<i64, MinuteBar>,
        covered_from_ms: Option<i64>,
        pending: BTreeMap<i64, MinuteBar>,
    },
    RowSet {
        rows: BTreeMap<(String, ViMarket), ViRow>,
        pending: BTreeMap<(String, ViMarket), ViRow>,
        reset: bool,
    },
}

impl StreamState {
    fn for_channel(channel: FeedChannel) -> StreamState {
        match channel {
            FeedChannel::Trades => StreamState::Append(AppendState::Trades(AppendBuffer::default())),
            FeedChannel::Program => StreamState::Append(AppendState::Program(AppendBuffer::default())),
            FeedChannel::Book | FeedChannel::Quote | FeedChannel::Index | FeedChannel::Brokers | FeedChannel::AfterHours => StreamState::Latest { value: None, pending: false },
            FeedChannel::Bars => StreamState::Bars { bars: BTreeMap::new(), covered_from_ms: None, pending: BTreeMap::new() },
            FeedChannel::Vi => StreamState::RowSet { rows: BTreeMap::new(), pending: BTreeMap::new(), reset: false },
        }
    }

    fn delivery(&self) -> Delivery {
        match self {
            StreamState::Append(_) | StreamState::Bars { .. } | StreamState::RowSet { .. } => Delivery::Ring,
            StreamState::Latest { .. } => Delivery::Latest,
        }
    }

    fn absorb(&mut self, data: MarketData) {
        match (self, data) {
            (StreamState::Append(AppendState::Trades(buffer)), MarketData::Trades { prints, .. }) => buffer.push(prints),
            (StreamState::Append(AppendState::Program(buffer)), MarketData::Program { rows, .. }) => buffer.push(rows),
            (StreamState::Latest { value, pending }, MarketData::Book { state, .. }) => {
                *value = Some(LatestValue::Book(state));
                *pending = true;
            }
            (StreamState::Latest { value, pending }, MarketData::Quote { state, .. }) => {
                *value = Some(LatestValue::Quote(state));
                *pending = true;
            }
            (StreamState::Latest { value, pending }, MarketData::Index { state, .. }) => {
                *value = Some(LatestValue::Index(state));
                *pending = true;
            }
            (StreamState::Latest { value, pending }, MarketData::Brokers { state, .. }) => {
                *value = Some(LatestValue::Brokers(state));
                *pending = true;
            }
            (StreamState::Latest { value, pending }, MarketData::AfterHours { state, .. }) => {
                *value = Some(LatestValue::AfterHours(state));
                *pending = true;
            }
            (StreamState::Bars { bars: stored, covered_from_ms, pending }, MarketData::Bars { bars, .. }) => {
                if *covered_from_ms != Some(bars.covered_from_ms) {
                    *covered_from_ms = Some(bars.covered_from_ms);
                    stored.retain(|start, _| *start >= bars.covered_from_ms);
                    pending.clear();
                }
                for bar in bars.bars {
                    stored.insert(bar.start_ms, bar);
                    pending.insert(bar.start_ms, bar);
                }
                while stored.len() > MAX_MINUTE_BARS {
                    stored.pop_first();
                }
            }
            (StreamState::RowSet { rows: stored, pending, reset: pending_reset }, MarketData::Vi { reset, rows }) => {
                if reset {
                    stored.clear();
                    pending.clear();
                    *pending_reset = true;
                }
                for row in rows {
                    let row_key = (row.code.clone(), row.market);
                    stored.insert(row_key.clone(), row.clone());
                    pending.insert(row_key, row);
                }
            }
            _ => {}
        }
    }

    fn seal(&mut self, recent_prints: usize) -> Vec<FeedBody> {
        match self {
            StreamState::Append(AppendState::Trades(buffer)) => buffer.seal(MAX_TRADES_PER_FRAME, recent_prints).into_iter().map(FeedBody::Trades).collect(),
            StreamState::Append(AppendState::Program(buffer)) => buffer.seal(MAX_PROGRAM_ROWS_PER_FRAME, recent_prints).into_iter().map(FeedBody::Program).collect(),
            StreamState::Latest { value, pending } => {
                if !std::mem::take(pending) {
                    return Vec::new();
                }
                value.clone().map(|latest| vec![latest.into_body()]).unwrap_or_default()
            }
            StreamState::Bars { covered_from_ms, pending, .. } => {
                if pending.is_empty() {
                    return Vec::new();
                }
                let changed: Vec<MinuteBar> = std::mem::take(pending).into_values().collect();
                let covered_from_ms = covered_from_ms.unwrap_or_default();
                changed.chunks(MAX_MINUTE_BARS).map(|chunk| FeedBody::Bars(MinuteBars { covered_from_ms, bars: chunk.to_vec() })).collect()
            }
            StreamState::RowSet { pending, reset, .. } => {
                let reset = std::mem::take(reset);
                if pending.is_empty() {
                    return if reset { vec![FeedBody::Vi(ViFrame { reset: true, rows: Vec::new() })] } else { Vec::new() };
                }
                let changed: Vec<ViRow> = std::mem::take(pending).into_values().collect();
                changed.chunks(MAX_VI_ROWS_PER_FRAME).enumerate().map(|(index, chunk)| FeedBody::Vi(ViFrame { reset: reset && index == 0, rows: chunk.to_vec() })).collect()
            }
        }
    }

    fn snapshot_bodies(&self) -> Vec<FeedBody> {
        match self {
            StreamState::Append(AppendState::Trades(buffer)) => vec![FeedBody::Trades(buffer.snapshot(MAX_TRADES_PER_FRAME))],
            StreamState::Append(AppendState::Program(buffer)) => vec![FeedBody::Program(buffer.snapshot(MAX_PROGRAM_ROWS_PER_FRAME))],
            StreamState::Latest { value, .. } => value.clone().map(|latest| vec![latest.into_body()]).unwrap_or_default(),
            StreamState::Bars { bars, covered_from_ms, .. } => {
                let Some(covered_from_ms) = *covered_from_ms else { return Vec::new() };
                vec![FeedBody::Bars(MinuteBars { covered_from_ms, bars: bars.values().copied().collect() })]
            }
            StreamState::RowSet { rows, .. } => {
                if rows.is_empty() {
                    return vec![FeedBody::Vi(ViFrame { reset: true, rows: Vec::new() })];
                }
                let all: Vec<ViRow> = rows.values().cloned().collect();
                all.chunks(MAX_VI_ROWS_PER_FRAME).enumerate().map(|(index, chunk)| FeedBody::Vi(ViFrame { reset: index == 0, rows: chunk.to_vec() })).collect()
            }
        }
    }
}

#[derive(Debug)]
pub struct Stream {
    epoch: u64,
    watchers: u32,
    idle_flushes: u32,
    seq: Sequence,
    ring: VecDeque<(Sequence, Bytes)>,
    state: StreamState,
}

fn encode(key: StreamKey, kind: FrameKind, sequence: Sequence, body: FeedBody) -> Bytes {
    let frame = FeedFrame { kind, venue: key.venue, symbol: key.symbol, sequence, body };
    Bytes::from(frame.to_bytes().expect("허브가 만드는 프레임은 상한 안이다"))
}

impl Stream {
    pub fn new(channel: FeedChannel, epoch: u64) -> Stream {
        Stream { epoch, watchers: 0, idle_flushes: 0, seq: Sequence::default(), ring: VecDeque::new(), state: StreamState::for_channel(channel) }
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn delivery(&self) -> Delivery {
        self.state.delivery()
    }

    pub fn watch(&mut self) {
        self.watchers += 1;
    }

    pub fn unwatch(&mut self) {
        self.watchers = self.watchers.saturating_sub(1);
    }

    pub fn idle(&mut self) -> u32 {
        self.idle_flushes = if self.watchers > 0 { 0 } else { self.idle_flushes.saturating_add(1) };
        self.idle_flushes
    }

    pub fn seq(&self) -> Sequence {
        self.seq
    }

    pub fn has_data(&self) -> bool {
        self.seq.0 > 0
    }

    pub fn absorb(&mut self, data: MarketData) {
        self.state.absorb(data);
    }

    fn push_frame(&mut self, key: StreamKey, body: FeedBody, ring_frames: usize) {
        self.seq = self.seq.next().expect("순번은 u64를 넘지 않는다");
        let bytes = encode(key, FrameKind::Delta, self.seq, body);
        self.ring.push_back((self.seq, bytes));
        while self.ring.len() > ring_frames {
            self.ring.pop_front();
        }
    }

    pub fn seal(&mut self, key: StreamKey, ring_frames: usize, recent_prints: usize) -> bool {
        let bodies = self.state.seal(recent_prints);
        let changed = !bodies.is_empty();
        for body in bodies {
            self.push_frame(key, body, ring_frames);
        }
        changed
    }

    pub fn snapshot(&self, key: StreamKey) -> Vec<Bytes> {
        if !self.has_data() {
            return Vec::new();
        }
        self.state.snapshot_bodies().into_iter().map(|body| encode(key, FrameKind::Snapshot, self.seq, body)).collect()
    }

    pub fn latest(&self) -> Option<Bytes> {
        self.ring.back().map(|(_, bytes)| bytes.clone())
    }

    pub fn after(&self, cursor: Sequence) -> Option<Vec<Bytes>> {
        if cursor >= self.seq {
            return Some(Vec::new());
        }
        let first = self.ring.front()?.0;
        if first.0 > cursor.0 + 1 {
            return None;
        }
        Some(self.ring.iter().filter(|(seq, _)| *seq > cursor).map(|(_, bytes)| bytes.clone()).collect())
    }
}
