use std::cmp::Reverse;
use std::collections::{BTreeMap, VecDeque};

use axum::body::Bytes;
use contract::feed::{
    FeedBody, FeedChannel, FeedFrame, FrameKind, MAX_MINUTE_BARS, MAX_PROGRAM_ROWS_PER_FRAME, MAX_TRADES_PER_FRAME, MAX_VI_ROWS_PER_FRAME, MAX_WHALE_EVENTS_PER_FRAME,
    MAX_WHALE_SUMMARIES_PER_FRAME, MinuteBar, MinuteBars, ProgramRow, Sequence, StreamKey, TradePrint, ViFrame, ViMarket, ViRow, WhaleFrame, WhaleRow, WhaleSummaryRow,
};
use contract::ingest::MarketData;

const WHALE_MAX_EVENTS: usize = 2_000;
const WHALE_SNAPSHOT_RECENT_CAP: usize = 1_000;
const WHALE_SNAPSHOT_LARGE_MIN_WON: i64 = 100_000_000;
const WHALE_SNAPSHOT_LARGE_CAP: usize = 1_000;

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

fn latest_body(data: MarketData) -> Option<FeedBody> {
    match data {
        MarketData::Book { state, .. } => Some(FeedBody::Book(state)),
        MarketData::Quote { state, .. } => Some(FeedBody::Quote(state)),
        MarketData::Index { state, .. } => Some(FeedBody::Index(state)),
        MarketData::Brokers { state, .. } => Some(FeedBody::Brokers(state)),
        MarketData::AfterHours { state, .. } => Some(FeedBody::AfterHours(state)),
        MarketData::Expected { state, .. } => Some(FeedBody::Expected(state)),
        _ => None,
    }
}

fn whale_order(row: &WhaleRow) -> (Reverse<i64>, Reverse<u64>) {
    (Reverse(row.at), Reverse(row.id))
}

fn tiered_cap_whales(events: &mut Vec<WhaleRow>) {
    if events.len() <= WHALE_MAX_EVENTS {
        return;
    }
    let recent_end = WHALE_SNAPSHOT_RECENT_CAP.min(events.len());
    let mut older_large = Vec::with_capacity(WHALE_SNAPSHOT_LARGE_CAP);
    for (index, event) in events.iter().enumerate().skip(recent_end) {
        if event.amount_won >= WHALE_SNAPSHOT_LARGE_MIN_WON {
            older_large.push(index);
            if older_large.len() == WHALE_SNAPSHOT_LARGE_CAP {
                break;
            }
        }
    }
    let fill_needed = WHALE_MAX_EVENTS.saturating_sub(recent_end + older_large.len());
    let mut filler = Vec::with_capacity(fill_needed);
    if fill_needed > 0 {
        for (index, event) in events.iter().enumerate().skip(recent_end) {
            if event.amount_won < WHALE_SNAPSHOT_LARGE_MIN_WON {
                filler.push(index);
                if filler.len() == fill_needed {
                    break;
                }
            }
        }
    }
    let mut keep = Vec::with_capacity(recent_end + older_large.len() + filler.len());
    keep.extend(0..recent_end);
    let mut large_pos = 0usize;
    let mut fill_pos = 0usize;
    while large_pos < older_large.len() && fill_pos < filler.len() {
        if older_large[large_pos] < filler[fill_pos] {
            keep.push(older_large[large_pos]);
            large_pos += 1;
        } else {
            keep.push(filler[fill_pos]);
            fill_pos += 1;
        }
    }
    keep.extend_from_slice(&older_large[large_pos..]);
    keep.extend_from_slice(&filler[fill_pos..]);
    let mut kept = vec![false; events.len()];
    for index in keep {
        kept[index] = true;
    }
    let mut cursor = 0usize;
    events.retain(|_| {
        let take = kept[cursor];
        cursor += 1;
        take
    });
}

fn chunk_whale_frames(reset: bool, watched_count: u32, events: Vec<WhaleRow>, summaries: Vec<WhaleSummaryRow>) -> Vec<FeedBody> {
    let mut event_chunks: VecDeque<Vec<WhaleRow>> = events.chunks(MAX_WHALE_EVENTS_PER_FRAME).map(<[WhaleRow]>::to_vec).collect();
    let mut summary_chunks: VecDeque<Vec<WhaleSummaryRow>> = summaries.chunks(MAX_WHALE_SUMMARIES_PER_FRAME).map(<[WhaleSummaryRow]>::to_vec).collect();
    let total = event_chunks.len().max(summary_chunks.len()).max(1);
    (0..total)
        .map(|index| {
            FeedBody::Whales(WhaleFrame {
                reset: reset && index == 0,
                watched_count,
                events: event_chunks.pop_front().unwrap_or_default(),
                summaries: summary_chunks.pop_front().unwrap_or_default(),
            })
        })
        .collect()
}

#[derive(Debug)]
enum StreamState {
    Append(AppendState),
    Latest {
        value: Option<FeedBody>,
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
    WhaleSet {
        watched_count: u32,
        events: Vec<WhaleRow>,
        summaries: BTreeMap<String, WhaleSummaryRow>,
        pending_events: Vec<WhaleRow>,
        pending_summaries: BTreeMap<String, WhaleSummaryRow>,
        pending_reset: bool,
        dirty: bool,
    },
}

impl StreamState {
    fn for_channel(channel: FeedChannel) -> StreamState {
        match channel {
            FeedChannel::Trades => StreamState::Append(AppendState::Trades(AppendBuffer::default())),
            FeedChannel::Program => StreamState::Append(AppendState::Program(AppendBuffer::default())),
            FeedChannel::Book | FeedChannel::Quote | FeedChannel::Index | FeedChannel::Brokers | FeedChannel::AfterHours | FeedChannel::Expected => StreamState::Latest { value: None, pending: false },
            FeedChannel::Bars => StreamState::Bars { bars: BTreeMap::new(), covered_from_ms: None, pending: BTreeMap::new() },
            FeedChannel::Vi => StreamState::RowSet { rows: BTreeMap::new(), pending: BTreeMap::new(), reset: false },
            FeedChannel::Whales => StreamState::WhaleSet {
                watched_count: 0,
                events: Vec::new(),
                summaries: BTreeMap::new(),
                pending_events: Vec::new(),
                pending_summaries: BTreeMap::new(),
                pending_reset: false,
                dirty: false,
            },
        }
    }

    fn delivery(&self) -> Delivery {
        match self {
            StreamState::Append(_) | StreamState::Bars { .. } | StreamState::RowSet { .. } | StreamState::WhaleSet { .. } => Delivery::Ring,
            StreamState::Latest { .. } => Delivery::Latest,
        }
    }

    fn keeps_snapshot_between_batches(&self) -> bool {
        matches!(self, StreamState::RowSet { .. } | StreamState::WhaleSet { .. })
    }

    fn absorb(&mut self, data: MarketData) {
        match (self, data) {
            (StreamState::Append(AppendState::Trades(buffer)), MarketData::Trades { prints, .. }) => buffer.push(prints),
            (StreamState::Append(AppendState::Program(buffer)), MarketData::Program { rows, .. }) => buffer.push(rows),
            (StreamState::Latest { value, pending }, data) => {
                if let Some(body) = latest_body(data) {
                    *value = Some(body);
                    *pending = true;
                }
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
            (
                StreamState::WhaleSet {
                    watched_count: stored_watched,
                    events: stored_events,
                    summaries: stored_summaries,
                    pending_events,
                    pending_summaries,
                    pending_reset,
                    dirty,
                },
                MarketData::Whales { reset, watched_count, events, summaries },
            ) => {
                if reset {
                    stored_events.clear();
                    stored_summaries.clear();
                    pending_events.clear();
                    pending_summaries.clear();
                    *pending_reset = true;
                    *dirty = true;
                }
                if *stored_watched != watched_count {
                    *stored_watched = watched_count;
                    *dirty = true;
                }
                if !events.is_empty() {
                    *dirty = true;
                    for event in events {
                        let key = whale_order(&event);
                        match stored_events.binary_search_by_key(&key, whale_order) {
                            Ok(pos) => stored_events[pos] = event.clone(),
                            Err(pos) => stored_events.insert(pos, event.clone()),
                        }
                        pending_events.push(event);
                    }
                    tiered_cap_whales(stored_events);
                }
                if !summaries.is_empty() {
                    *dirty = true;
                    for summary in summaries {
                        let code = summary.code.clone();
                        stored_summaries.insert(code.clone(), summary.clone());
                        pending_summaries.insert(code, summary);
                    }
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
                value.clone().into_iter().collect()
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
            StreamState::WhaleSet { watched_count, pending_events, pending_summaries, pending_reset, dirty, .. } => {
                let reset = std::mem::take(pending_reset);
                let changed = std::mem::take(dirty);
                if !reset && !changed && pending_events.is_empty() && pending_summaries.is_empty() {
                    return Vec::new();
                }
                let events = std::mem::take(pending_events);
                let summaries: Vec<WhaleSummaryRow> = std::mem::take(pending_summaries).into_values().collect();
                chunk_whale_frames(reset, *watched_count, events, summaries)
            }
        }
    }

    fn snapshot_bodies(&self) -> Vec<FeedBody> {
        match self {
            StreamState::Append(AppendState::Trades(buffer)) => vec![FeedBody::Trades(buffer.snapshot(MAX_TRADES_PER_FRAME))],
            StreamState::Append(AppendState::Program(buffer)) => vec![FeedBody::Program(buffer.snapshot(MAX_PROGRAM_ROWS_PER_FRAME))],
            StreamState::Latest { value, .. } => value.clone().into_iter().collect(),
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
            StreamState::WhaleSet { watched_count, events, summaries, .. } => {
                chunk_whale_frames(true, *watched_count, events.clone(), summaries.values().cloned().collect())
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
    snapshot_cache: Option<(Sequence, Vec<Bytes>)>,
    snapshot_encodes: u64,
}

fn encode(key: StreamKey, kind: FrameKind, sequence: Sequence, body: FeedBody) -> Bytes {
    let frame = FeedFrame { kind, venue: key.venue, symbol: key.symbol, sequence, body };
    Bytes::from(frame.to_bytes().expect("허브가 만드는 프레임은 상한 안이다"))
}

impl Stream {
    pub fn new(channel: FeedChannel, epoch: u64) -> Stream {
        Stream {
            epoch,
            watchers: 0,
            idle_flushes: 0,
            seq: Sequence::default(),
            ring: VecDeque::new(),
            state: StreamState::for_channel(channel),
            snapshot_cache: None,
            snapshot_encodes: 0,
        }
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
        self.snapshot_cache = None;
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

    pub fn snapshot(&mut self, key: StreamKey, held_for_batch: &mut Vec<StreamKey>) -> Vec<Bytes> {
        if !self.has_data() {
            return Vec::new();
        }
        if let Some((cached_seq, frames)) = &self.snapshot_cache
            && *cached_seq == self.seq
        {
            return frames.clone();
        }
        self.snapshot_encodes += 1;
        let frames: Vec<Bytes> = self.state.snapshot_bodies().into_iter().map(|body| encode(key, FrameKind::Snapshot, self.seq, body)).collect();
        self.snapshot_cache = Some((self.seq, frames.clone()));
        if !self.state.keeps_snapshot_between_batches() {
            held_for_batch.push(key);
        }
        frames
    }

    pub fn release_snapshot(&mut self) {
        self.snapshot_cache = None;
    }

    pub fn snapshot_encodes(&self) -> u64 {
        self.snapshot_encodes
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
        Some(self.ring.range((cursor.0 + 1 - first.0) as usize..).map(|(_, bytes)| bytes.clone()).collect())
    }
}
