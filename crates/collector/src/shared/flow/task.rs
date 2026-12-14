use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use domain::StockCode;
use server::shared_data::{FlowLinkEvent as LinkEvent, FlowRow, MicroLiveRow};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Utf8Bytes;

use crate::shared::TapParseStats;
use super::FlowKindSpec;
use super::read::{CompiledKind, read_rows};
use super::store::FileFlowStore;
use crate::kst::KstTime;
use crate::shared::live_tap::{BlockingStore, INPUT_CAPACITY, REPORT_EVERY, delayed_interval, finish_task};

pub const FLUSH_EVERY: Duration = Duration::from_secs(1);
pub const LIVE_MICRO_EVERY: Duration = Duration::from_secs(5);
const ALIVE_EVERY: Duration = Duration::from_secs(30);
const MAX_PENDING_ROWS_PER_STREAM: usize = 16_384;
const MAX_PENDING_LINKS: usize = 1_024;
const WHALE_MIN_WON: i128 = 100_000_000;
const MILLION_WON: i64 = 1_000_000;

#[derive(Debug, Default)]
pub struct FlowStats {
    dropped: AtomicU64,
    rows: AtomicU64,
    skipped: AtomicU64,
    unreadable: AtomicU64,
    blocks: AtomicU64,
    evicted: AtomicU64,
    store_errors: AtomicU64,
}

impl FlowStats {
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn rows(&self) -> u64 {
        self.rows.load(Ordering::Relaxed)
    }

    pub fn blocks(&self) -> u64 {
        self.blocks.load(Ordering::Relaxed)
    }

    pub fn evicted(&self) -> u64 {
        self.evicted.load(Ordering::Relaxed)
    }

    pub fn store_errors(&self) -> u64 {
        self.store_errors.load(Ordering::Relaxed)
    }

    fn add(counter: &AtomicU64, count: u64) {
        counter.fetch_add(count, Ordering::Relaxed);
    }
}

enum Input {
    Frame { recv_ms: i64, text: Utf8Bytes },
    Link { recv_ms: i64, live: bool },
}

#[derive(Clone)]
pub struct FlowFeed {
    input: mpsc::Sender<Input>,
    needles: Arc<Vec<String>>,
    stats: Arc<FlowStats>,
}

impl FlowFeed {
    pub fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        let raw = text.as_str();
        if !self.needles.iter().any(|needle| raw.contains(needle.as_str())) {
            return;
        }
        if self.input.try_send(Input::Frame { recv_ms, text: text.clone() }).is_err() {
            FlowStats::add(&self.stats.dropped, 1);
        }
    }

    pub fn link(&self, recv_ms: i64, live: bool) {
        if self.input.try_send(Input::Link { recv_ms, live }).is_err() {
            FlowStats::add(&self.stats.dropped, 1);
        }
    }
}

pub struct FlowWorker {
    task: JoinHandle<()>,
    stats: Arc<FlowStats>,
}

impl FlowWorker {
    pub fn stats(&self) -> Arc<FlowStats> {
        self.stats.clone()
    }

    pub async fn finish(self) {
        finish_task(self.task, "종목 흐름 쓰기가 정한 시간 안에 끝나지 않아 멈춥니다").await;
    }
}

pub fn spawn(kinds: &'static [FlowKindSpec], store: FileFlowStore, now_ms: i64) -> (FlowFeed, FlowWorker) {
    spawn_counted(kinds, store, now_ms, Arc::new(TapParseStats::default()))
}

pub(crate) fn spawn_counted(kinds: &'static [FlowKindSpec], store: FileFlowStore, now_ms: i64, parse_stats: Arc<TapParseStats>) -> (FlowFeed, FlowWorker) {
    let (input, receiver) = mpsc::channel(INPUT_CAPACITY);
    let needles = Arc::new(kinds.iter().map(|spec| format!("\"{}\"", spec.type_code)).collect());
    let stats = Arc::new(FlowStats::default());
    let task = tokio::spawn(run(receiver, kinds, store, stats.clone(), now_ms, parse_stats));
    (FlowFeed { input, needles, stats: stats.clone() }, FlowWorker { task, stats })
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct StreamKey {
    date: u32,
    type_code: &'static str,
    symbol: String,
}

struct PendingStream {
    fids: &'static [u32],
    rows: VecDeque<FlowRow>,
}

struct PendingBatch {
    key: StreamKey,
    fids: &'static [u32],
    rows: Vec<FlowRow>,
}

const COMBINED_SUFFIX: &str = "_AL";
const NXT_SUFFIX: &str = "_NX";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StockStream {
    Combined,
    Krx,
    Nxt,
}

struct StreamSlots<T> {
    combined: Option<T>,
    krx: Option<T>,
    nxt: Option<T>,
}

impl<T> Default for StreamSlots<T> {
    fn default() -> Self {
        Self { combined: None, krx: None, nxt: None }
    }
}

impl<T> StreamSlots<T> {
    fn get(&self, stream: StockStream) -> Option<&T> {
        match stream {
            StockStream::Combined => self.combined.as_ref(),
            StockStream::Krx => self.krx.as_ref(),
            StockStream::Nxt => self.nxt.as_ref(),
        }
    }

    fn preferred(&self) -> Option<&T> {
        self.combined.as_ref().or(self.krx.as_ref()).or(self.nxt.as_ref())
    }

    fn get_or_insert_default(&mut self, stream: StockStream) -> &mut T
    where
        T: Default,
    {
        let slot = match stream {
            StockStream::Combined => &mut self.combined,
            StockStream::Krx => &mut self.krx,
            StockStream::Nxt => &mut self.nxt,
        };
        slot.get_or_insert_with(T::default)
    }
}

#[derive(Default, Clone, Copy)]
struct ProgramLiveAcc {
    last_recv_ms: Option<i64>,
    net_won: i64,
}

#[derive(Default, Clone, Copy)]
struct TradeLiveAcc {
    whale_net_won: i64,
}

#[derive(Default)]
struct SymbolLiveAcc {
    recovered: Option<MicroLiveRow>,
    programs: StreamSlots<ProgramLiveAcc>,
    trades: StreamSlots<TradeLiveAcc>,
    vi_count: u32,
}

impl SymbolLiveAcc {
    fn from_recovered(row: MicroLiveRow) -> Self {
        Self { recovered: Some(row), programs: StreamSlots::default(), trades: StreamSlots::default(), vi_count: 0 }
    }

    fn to_row(&self) -> MicroLiveRow {
        let (program_net_won, program_recv_ms) = match (self.programs.preferred(), self.recovered) {
            (Some(live), Some(rec)) => {
                let live_ms = live.last_recv_ms.unwrap_or(0);
                if rec.program_recv_ms > live_ms {
                    (rec.program_net_won, rec.program_recv_ms)
                } else {
                    (live.net_won, live_ms)
                }
            }
            (Some(live), None) => (live.net_won, live.last_recv_ms.unwrap_or(0)),
            (None, Some(rec)) => (rec.program_net_won, rec.program_recv_ms),
            (None, None) => (0, 0),
        };
        let whale_net_won = self
            .recovered
            .map_or(0, |rec| rec.whale_net_won)
            .saturating_add(self.trades.preferred().map_or(0, |trade| trade.whale_net_won));
        let vi_count = self.recovered.map_or(0, |rec| rec.vi_count).saturating_add(self.vi_count);
        MicroLiveRow { program_net_won, program_recv_ms, whale_net_won, vi_count }
    }
}

fn parse_stream_symbol(raw: &str) -> Option<(&str, StockStream)> {
    let trimmed = raw.trim();
    let (code, stream) = if let Some(code) = trimmed.strip_suffix(COMBINED_SUFFIX) {
        (code, StockStream::Combined)
    } else if let Some(code) = trimmed.strip_suffix(NXT_SUFFIX) {
        (code, StockStream::Nxt)
    } else {
        (trimmed, StockStream::Krx)
    };
    StockCode::parse(code).ok().map(|_| (code, stream))
}

struct LiveMicroState {
    date: u32,
    last_recv_ms: i64,
    symbols: BTreeMap<String, SymbolLiveAcc>,
    dirty: bool,
}

impl LiveMicroState {
    fn new(date: u32) -> Self {
        Self { date, last_recv_ms: 0, symbols: BTreeMap::new(), dirty: false }
    }

    fn rollover(&mut self, next_date: u32) {
        self.date = next_date;
        self.last_recv_ms = 0;
        self.symbols.clear();
        self.dirty = false;
    }

    fn snapshot_rows(&self) -> BTreeMap<String, MicroLiveRow> {
        self.symbols.iter().map(|(symbol, acc)| (symbol.clone(), acc.to_row())).collect()
    }

    fn record(&mut self, date: u32, type_code: &str, raw_item: &str, symbol: &str, fids: &[u32], row: &FlowRow) {
        if !matches!(type_code, "0w" | "0B" | "1h") || date < self.date {
            return;
        }
        if date > self.date {
            self.rollover(date);
        }
        match type_code {
            "0w" => {
                let Some((code, stream)) = parse_stream_symbol(raw_item) else {
                    return;
                };
                let sell = fid_value(fids, &row.values, 204).and_then(parse_abs_i64);
                let buy = fid_value(fids, &row.values, 208).and_then(parse_abs_i64);
                let net = fid_value(fids, &row.values, 212).and_then(parse_signed_i64);
                if sell.is_none() && buy.is_none() && net.is_none() {
                    return;
                }
                let entry = self.symbols.entry(code.to_owned()).or_default();
                let acc = entry.programs.get_or_insert_default(stream);
                if acc.last_recv_ms.is_none_or(|last| row.recv_ms >= last) {
                    acc.last_recv_ms = Some(row.recv_ms);
                    acc.net_won = net.unwrap_or(0).saturating_mul(MILLION_WON);
                    self.last_recv_ms = self.last_recv_ms.max(row.recv_ms);
                    self.dirty = true;
                }
            }
            "0B" => {
                let Some((code, stream)) = parse_stream_symbol(raw_item) else {
                    return;
                };
                let Some(price) = fid_value(fids, &row.values, 10).and_then(parse_abs_i64).filter(|&v| v > 0) else {
                    return;
                };
                let Some((side, qty)) = fid_value(fids, &row.values, 15).and_then(parse_trade_qty) else {
                    return;
                };
                let entry = self.symbols.entry(code.to_owned()).or_default();
                let stream_was_absent = entry.trades.get(stream).is_none();
                let acc = entry.trades.get_or_insert_default(stream);
                if stream_was_absent {
                    self.last_recv_ms = self.last_recv_ms.max(row.recv_ms);
                    self.dirty = true;
                }
                let notional = i128::from(price) * i128::from(qty);
                if notional >= WHALE_MIN_WON {
                    let delta = notional.min(i128::from(i64::MAX)) as i64;
                    match side {
                        TradeSign::Buy => {
                            acc.whale_net_won = acc.whale_net_won.saturating_add(delta);
                            self.last_recv_ms = self.last_recv_ms.max(row.recv_ms);
                            self.dirty = true;
                        }
                        TradeSign::Sell => {
                            acc.whale_net_won = acc.whale_net_won.saturating_sub(delta);
                            self.last_recv_ms = self.last_recv_ms.max(row.recv_ms);
                            self.dirty = true;
                        }
                        TradeSign::Neutral => {}
                    }
                }
            }
            "1h" => {
                if StockCode::parse(symbol).is_err() {
                    return;
                }
                let Some(kind) = fid_value(fids, &row.values, 9068) else { return };
                let Some(direction) = fid_value(fids, &row.values, 9069) else { return };
                if !matches!(kind.trim(), "1" | "2" | "3") || !matches!(direction.trim(), "1" | "2") {
                    return;
                }
                let release = fid_value(fids, &row.values, 1224);
                if release.is_some_and(|value| !matches!(value.trim(), "" | "000000")) {
                    return;
                }
                let entry = self.symbols.entry(symbol.to_owned()).or_default();
                entry.vi_count = entry.vi_count.saturating_add(1);
                self.last_recv_ms = self.last_recv_ms.max(row.recv_ms);
                self.dirty = true;
            }
            _ => {}
        }
    }
}

#[derive(Clone, Copy)]
enum TradeSign {
    Buy,
    Sell,
    Neutral,
}

fn fid_value<'a>(fids: &[u32], values: &'a [Option<String>], target: u32) -> Option<&'a str> {
    let idx = fids.iter().position(|&fid| fid == target)?;
    values.get(idx)?.as_deref()
}

fn parse_signed_i64(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    trimmed.parse::<i64>().ok()
}

fn parse_abs_i64(text: &str) -> Option<i64> {
    parse_signed_i64(text).map(i64::saturating_abs)
}

fn parse_trade_qty(text: &str) -> Option<(TradeSign, i64)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (sign, digits) = if let Some(rest) = trimmed.strip_prefix('+') {
        (TradeSign::Buy, rest)
    } else if let Some(rest) = trimmed.strip_prefix('-') {
        (TradeSign::Sell, rest)
    } else {
        (TradeSign::Neutral, trimmed)
    };
    let qty = digits.parse::<i64>().ok()?;
    (qty > 0).then_some((sign, qty))
}

struct Writer {
    store: BlockingStore<FileFlowStore>,
    kinds: Vec<CompiledKind>,
    pending: BTreeMap<StreamKey, PendingStream>,
    pending_links: VecDeque<(u32, i64, LinkEvent)>,
    live_micro: LiveMicroState,
    start_ms: i64,
    started_at: Instant,
    last_ms: i64,
    stats: Arc<FlowStats>,
    parse_stats: Arc<TapParseStats>,
}

async fn run(
    mut receiver: mpsc::Receiver<Input>,
    kinds: &'static [FlowKindSpec],
    store: FileFlowStore,
    stats: Arc<FlowStats>,
    now_ms: i64,
    parse_stats: Arc<TapParseStats>,
) {
    let mut flush = delayed_interval(FLUSH_EVERY);
    let mut live_micro = delayed_interval(LIVE_MICRO_EVERY);
    let mut alive = delayed_interval(ALIVE_EVERY);
    let mut report = delayed_interval(REPORT_EVERY);
    let initial_date = KstTime::from_unix_ms(now_ms).date;
    let mut writer = Writer {
        store: BlockingStore::new(store),
        kinds: CompiledKind::compile_all(kinds),
        pending: BTreeMap::new(),
        pending_links: VecDeque::new(),
        live_micro: LiveMicroState::new(initial_date),
        start_ms: now_ms,
        started_at: Instant::now(),
        last_ms: now_ms,
        stats,
        parse_stats,
    };
    writer.load_live_micro(initial_date).await;
    writer.record_link(now_ms, LinkEvent::Start).await;
    loop {
        tokio::select! {
            received = receiver.recv() => match received {
                Some(item) => writer.take(item).await,
                None => break,
            },
            _ = flush.tick() => {
                writer.take_queued(&mut receiver).await;
                writer.flush().await;
            }
            _ = live_micro.tick() => {
                writer.take_queued(&mut receiver).await;
                writer.flush_live_micro().await;
            }
            _ = alive.tick() => {
                let now = writer.current_ms();
                writer.record_link(now, LinkEvent::Alive).await;
            }
            _ = report.tick() => writer.report(),
        }
    }
    writer.flush().await;
    writer.flush_live_micro().await;
    let end_ms = writer.current_ms();
    writer.record_link(end_ms, LinkEvent::End).await;
}

impl Writer {
    fn current_ms(&self) -> i64 {
        let elapsed = i64::try_from(self.started_at.elapsed().as_millis()).unwrap_or(i64::MAX);
        self.last_ms.max(self.start_ms.saturating_add(elapsed))
    }

    async fn with_store<T: Send + 'static>(&mut self, work: impl FnOnce(&mut FileFlowStore) -> T + Send + 'static) -> Option<T> {
        self.store.run(work, "종목 흐름 파일 작업이 멈춰 이 자식의 흐름 쓰기를 그만둡니다").await
    }

    async fn take(&mut self, item: Input) {
        match item {
            Input::Frame { recv_ms, text } => {
                let date = KstTime::from_unix_ms(recv_ms).date;
                if date > self.live_micro.date && self.live_micro.dirty {
                    self.flush_live_micro().await;
                }
                self.take_frame(recv_ms, text);
            }
            Input::Link { recv_ms, live } => {
                self.last_ms = self.last_ms.max(recv_ms);
                let event = if live { LinkEvent::Live } else { LinkEvent::Down };
                self.record_link(recv_ms, event).await;
            }
        }
    }

    fn take_frame(&mut self, recv_ms: i64, text: Utf8Bytes) {
        self.last_ms = self.last_ms.max(recv_ms);
        let date = KstTime::from_unix_ms(recv_ms).date;
        let pending = &mut self.pending;
        let live_micro = &mut self.live_micro;
        let stats = &self.stats;
        self.parse_stats.lane_parses.fetch_add(1, Ordering::Relaxed);
        let result = read_rows(text.as_str(), recv_ms, &self.kinds, |extracted| {
            live_micro.record(date, extracted.type_code, extracted.raw_item, extracted.symbol, extracted.fids, &extracted.row);
            let key = StreamKey { date, type_code: extracted.type_code, symbol: extracted.symbol.to_owned() };
            let stream = pending
                .entry(key)
                .or_insert_with(|| PendingStream { fids: extracted.fids, rows: VecDeque::new() });
            stream.fids = extracted.fids;
            if stream.rows.len() >= MAX_PENDING_ROWS_PER_STREAM {
                stream.rows.pop_front();
                FlowStats::add(&stats.evicted, 1);
            }
            stream.rows.push_back(extracted.row);
        });
        match result {
            Ok(reading) => {
                FlowStats::add(&stats.rows, reading.rows);
                FlowStats::add(&stats.skipped, reading.skipped);
            }
            Err(_) => FlowStats::add(&stats.unreadable, 1),
        }
    }

    async fn take_queued(&mut self, receiver: &mut mpsc::Receiver<Input>) {
        for _ in 0..receiver.len() {
            match receiver.try_recv() {
                Ok(item) => self.take(item).await,
                Err(_) => break,
            }
        }
    }

    async fn record_link(&mut self, t: i64, event: LinkEvent) {
        let date = KstTime::from_unix_ms(t).date;
        if self.pending_links.len() >= MAX_PENDING_LINKS {
            self.pending_links.pop_front();
            FlowStats::add(&self.stats.evicted, 1);
        }
        self.pending_links.push_back((date, t, event));
        self.flush_links().await;
    }

    async fn flush_links(&mut self) {
        if self.pending_links.is_empty() {
            return;
        }
        let queued: Vec<(u32, i64, LinkEvent)> = self.pending_links.drain(..).collect();
        let outcome = self
            .with_store(move |store| {
                let mut failed = Vec::new();
                for (date, t, event) in queued {
                    if let Err(error) = store.append_link(date, t, event) {
                        tracing::warn!(%error, date, ?event, "종목 흐름 연결 기록을 쓰지 못했습니다");
                        failed.push((date, t, event));
                    }
                }
                failed
            })
            .await;
        if let Some(failed) = outcome
            && !failed.is_empty()
        {
            FlowStats::add(&self.stats.store_errors, failed.len() as u64);
            for item in failed.into_iter().rev() {
                self.pending_links.push_front(item);
            }
            while self.pending_links.len() > MAX_PENDING_LINKS {
                self.pending_links.pop_front();
                FlowStats::add(&self.stats.evicted, 1);
            }
        }
    }

    async fn flush(&mut self) {
        self.flush_links().await;
        if self.pending.is_empty() {
            return;
        }
        let batches: Vec<PendingBatch> = std::mem::take(&mut self.pending)
            .into_iter()
            .filter(|(_, stream)| !stream.rows.is_empty())
            .map(|(key, stream)| PendingBatch { key, fids: stream.fids, rows: stream.rows.into_iter().collect() })
            .collect();
        if batches.is_empty() {
            return;
        }
        let outcome = self
            .with_store(move |store| {
                let mut written_blocks = 0u64;
                let mut failed = Vec::new();
                for batch in batches {
                    match store.append_rows(batch.key.date, batch.key.type_code, &batch.key.symbol, batch.fids, &batch.rows) {
                        Ok(()) => written_blocks += 1,
                        Err(error) => {
                            tracing::warn!(
                                %error,
                                date = batch.key.date,
                                type_code = batch.key.type_code,
                                symbol = %batch.key.symbol,
                                "종목 흐름 블록을 쓰지 못했습니다. 다음 주기에 다시 시도합니다"
                            );
                            failed.push(batch);
                        }
                    }
                }
                (written_blocks, failed)
            })
            .await;
        if let Some((written_blocks, failed)) = outcome {
            FlowStats::add(&self.stats.blocks, written_blocks);
            if !failed.is_empty() {
                FlowStats::add(&self.stats.store_errors, failed.len() as u64);
                for batch in failed {
                    let stream = self
                        .pending
                        .entry(batch.key)
                        .or_insert_with(|| PendingStream { fids: batch.fids, rows: VecDeque::new() });
                    for row in batch.rows.into_iter().rev() {
                        stream.rows.push_front(row);
                    }
                    while stream.rows.len() > MAX_PENDING_ROWS_PER_STREAM {
                        stream.rows.pop_front();
                        FlowStats::add(&self.stats.evicted, 1);
                    }
                }
            }
        }
    }

    async fn load_live_micro(&mut self, date: u32) {
        if let Some(Some(snapshot)) = self.with_store(move |store| store.load_micro_live(date)).await {
            self.live_micro.date = snapshot.date;
            self.live_micro.last_recv_ms = snapshot.updated_at_ms;
            self.live_micro.symbols = snapshot
                .rows
                .into_iter()
                .map(|(symbol, row)| (symbol, SymbolLiveAcc::from_recovered(row)))
                .collect();
            self.live_micro.dirty = false;
        }
    }

    async fn flush_live_micro(&mut self) {
        if !self.live_micro.dirty {
            return;
        }
        let date = self.live_micro.date;
        let updated_at_ms = if self.live_micro.last_recv_ms > 0 {
            self.live_micro.last_recv_ms
        } else {
            self.current_ms()
        };
        let rows = self.live_micro.snapshot_rows();
        self.live_micro.dirty = false;
        let outcome = self
            .with_store(move |store| store.write_micro_live(date, updated_at_ms, rows))
            .await;
        match outcome {
            Some(Ok(())) => {}
            Some(Err(error)) => {
                self.live_micro.dirty = true;
                FlowStats::add(&self.stats.store_errors, 1);
                tracing::warn!(%error, date, "일별 라이브 미시 스냅샷을 쓰지 못했습니다. 다음 주기에 다시 시도합니다");
            }
            None => {
                self.live_micro.dirty = true;
            }
        }
    }

    fn report(&self) {
        let stats = &self.stats;
        tracing::info!(
            rows = stats.rows.load(Ordering::Relaxed),
            blocks = stats.blocks.load(Ordering::Relaxed),
            dropped = stats.dropped.load(Ordering::Relaxed),
            evicted = stats.evicted.load(Ordering::Relaxed),
            skipped = stats.skipped.load(Ordering::Relaxed),
            unreadable = stats.unreadable.load(Ordering::Relaxed),
            store_errors = stats.store_errors.load(Ordering::Relaxed),
            "종목 흐름 쓰기 누계"
        );
    }
}
