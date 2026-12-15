use std::collections::BTreeSet;
use std::fmt::Write as _;

use contract::SymbolCode;
use contract::feed::{FeedChannel, SourceState};
use contract::ingest::DemandKey;
use tokio::time::{Duration, Instant};

pub const SOURCE_LOG_WINDOW: Duration = Duration::from_secs(1);
pub const MAX_LOG_ITEMS: usize = 5;

pub fn format_bounded_list<'a>(items: impl ExactSizeIterator<Item = &'a str>, limit: usize) -> String {
    let total = items.len();
    let mut out = String::new();
    for (index, item) in items.take(limit).enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(item);
    }
    if let Some(extra) = total.checked_sub(limit).filter(|extra| *extra > 0) {
        let _ = write!(out, " (+{extra})");
    }
    out
}

pub(super) struct SourceLogBatch {
    flush_at: Instant,
    total: usize,
    interrupted: usize,
    restored: usize,
    symbols: BTreeSet<SymbolCode>,
    channels: BTreeSet<FeedChannel>,
    keys: BTreeSet<String>,
}

impl SourceLogBatch {
    pub(super) fn new(flush_at: Instant) -> SourceLogBatch {
        SourceLogBatch {
            flush_at,
            total: 0,
            interrupted: 0,
            restored: 0,
            symbols: BTreeSet::new(),
            channels: BTreeSet::new(),
            keys: BTreeSet::new(),
        }
    }

    pub(super) fn flush_at(&self) -> Instant {
        self.flush_at
    }

    pub(super) fn push(&mut self, key: &DemandKey, state: SourceState, serving: String) {
        self.total += 1;
        match state {
            SourceState::Interrupted => self.interrupted += 1,
            SourceState::Restored => self.restored += 1,
        }
        self.symbols.insert(key.symbol.clone());
        self.channels.insert(key.channel);
        self.keys.insert(serving);
    }

    pub(super) fn emit(self) {
        if self.total == 0 {
            return;
        }
        let state = match (self.interrupted, self.restored) {
            (_, 0) => "Interrupted",
            (0, _) => "Restored",
            _ => "mixed",
        };
        let symbols = format_bounded_list(self.symbols.iter().map(SymbolCode::as_str), MAX_LOG_ITEMS);
        let channels = format_bounded_list(self.channels.iter().map(|channel| channel.as_str()), FeedChannel::ALL.len());
        let keys = format_bounded_list(self.keys.iter().map(String::as_str), MAX_LOG_ITEMS);
        tracing::info!(
            state = %state,
            symbol = %symbols,
            channel = %channels,
            key = %keys,
            count = self.total,
            interrupted = self.interrupted,
            restored = self.restored,
            "원천 상태가 바뀌었다"
        );
    }
}
