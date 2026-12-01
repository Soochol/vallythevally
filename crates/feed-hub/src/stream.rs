use std::collections::{BTreeMap, VecDeque};

use axum::body::Bytes;
use contract::feed::{BookState, FeedBody, FeedChannel, FeedFrame, FrameKind, MAX_MINUTE_BARS, MAX_TRADES_PER_FRAME, MinuteBar, MinuteBars, QuoteState, Sequence, StreamKey, TradePrint};
use contract::ingest::MarketData;

#[derive(Debug, Default)]
pub struct Stream {
    epoch: u64,
    watchers: u32,
    idle_flushes: u32,
    seq: Sequence,
    ring: VecDeque<(Sequence, Bytes)>,
    recent: VecDeque<TradePrint>,
    book: Option<BookState>,
    quote: Option<QuoteState>,
    pending_trades: Vec<TradePrint>,
    pending_state: bool,
    bars: BTreeMap<i64, MinuteBar>,
    covered_from_ms: Option<i64>,
    pending_bars: BTreeMap<i64, MinuteBar>,
}

fn encode(key: StreamKey, kind: FrameKind, sequence: Sequence, body: FeedBody) -> Bytes {
    let frame = FeedFrame { kind, venue: key.venue, symbol: key.symbol, sequence, body };
    Bytes::from(frame.to_bytes().expect("허브가 만드는 프레임은 상한 안이다"))
}

impl Stream {
    pub fn new(epoch: u64) -> Stream {
        Stream { epoch, ..Stream::default() }
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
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
        match data {
            MarketData::Trades { prints, .. } => self.pending_trades.extend(prints),
            MarketData::Book { state, .. } => {
                self.book = Some(state);
                self.pending_state = true;
            }
            MarketData::Quote { state, .. } => {
                self.quote = Some(state);
                self.pending_state = true;
            }
            MarketData::Bars { bars, .. } => {
                if self.covered_from_ms != Some(bars.covered_from_ms) {
                    self.covered_from_ms = Some(bars.covered_from_ms);
                    self.bars.retain(|start, _| *start >= bars.covered_from_ms);
                    self.pending_bars.clear();
                }
                for bar in bars.bars {
                    self.bars.insert(bar.start_ms, bar);
                    self.pending_bars.insert(bar.start_ms, bar);
                }
                while self.bars.len() > MAX_MINUTE_BARS {
                    self.bars.pop_first();
                }
            }
        }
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
        let before = self.seq;
        if !self.pending_trades.is_empty() {
            let prints = std::mem::take(&mut self.pending_trades);
            for chunk in prints.chunks(MAX_TRADES_PER_FRAME) {
                self.push_frame(key, FeedBody::Trades(chunk.to_vec()), ring_frames);
            }
            self.recent.extend(prints);
            while self.recent.len() > recent_prints {
                self.recent.pop_front();
            }
        }
        if !self.pending_bars.is_empty() {
            let changed: Vec<MinuteBar> = std::mem::take(&mut self.pending_bars).into_values().collect();
            let covered_from_ms = self.covered_from_ms.unwrap_or_default();
            for chunk in changed.chunks(MAX_MINUTE_BARS) {
                self.push_frame(key, FeedBody::Bars(MinuteBars { covered_from_ms, bars: chunk.to_vec() }), ring_frames);
            }
        }
        if std::mem::take(&mut self.pending_state) {
            let body = match (self.book.clone(), self.quote) {
                (Some(book), _) => FeedBody::Book(book),
                (None, Some(quote)) => FeedBody::Quote(quote),
                (None, None) => return self.seq != before,
            };
            self.push_frame(key, body, ring_frames);
        }
        self.seq != before
    }

    pub fn snapshot(&self, key: StreamKey) -> Option<Bytes> {
        if !self.has_data() {
            return None;
        }
        let body = match key.channel {
            FeedChannel::Book => FeedBody::Book(self.book.clone()?),
            FeedChannel::Quote => FeedBody::Quote(self.quote?),
            FeedChannel::Bars => FeedBody::Bars(MinuteBars { covered_from_ms: self.covered_from_ms?, bars: self.bars.values().copied().collect() }),
            FeedChannel::Trades => FeedBody::Trades(self.recent.iter().rev().take(MAX_TRADES_PER_FRAME).rev().copied().collect()),
        };
        Some(encode(key, FrameKind::Snapshot, self.seq, body))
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
