use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedVenue, SourceState};
use contract::ingest::{DemandKey, IngestEvent, MarketData};
use domain::{IndexCode, KstTime, Symbol, Volume};
pub use hub_tap::{
    Decoder as TapDecoder, FORMAT_FOLDER as TAP_FOLDER, FormatError as TapFormatError, MAX_KEY_NAME_LEN, MAX_RECORD_BYTES, Record as TapRecord,
    RecordKind as TapKind, SOCKET_SUFFIX, is_valid_key_name,
};
use kiwoom_core::realtime::{DayTotals, FidText, RealItem, RealTick, parse_real_fields};
use serde::Deserialize;
use serde::de::{Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::value::RawValue;
use market_time::Clock;
use broker_io::market_source::stream::StreamEvent;
use broker_io::market_source::vi::ViSignal;
use tokio::io::AsyncReadExt;
use tokio::net::UnixStream;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::{Duration, Instant, sleep, sleep_until};

use crate::broker::{BarWants, Normalizer};
use crate::demand::DemandBook;
use crate::engine::{COMMAND_BUFFER, IngestCommand, IngestConfig, SESSION_EVENT_BUFFER};
use crate::expected::NxtListing;
use crate::pool::KeyName;

mod log;

pub use log::{MAX_LOG_ITEMS, SOURCE_LOG_WINDOW, format_bounded_list};
use log::SourceLogBatch;

pub const RECONNECT_DELAY: Duration = Duration::from_secs(1);
const READ_BYTES: usize = 64 * 1024;
const VI_SETTLE_TICK_SECS: i64 = 5;

pub fn socket_path(dir: &Path, key: &KeyName) -> PathBuf {
    hub_tap::socket_path(dir, &key.0)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TapKeyPlan {
    pub name: KeyName,
    pub stocks: Vec<SymbolCode>,
    pub carries_index: bool,
    pub carries_vi: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TapPlan {
    pub keys: Vec<TapKeyPlan>,
}

#[derive(Debug, Clone)]
pub struct TapConfig {
    pub dir: PathBuf,
    pub reconnect: Duration,
    pub ingest: IngestConfig,
}

impl TapConfig {
    pub fn new(dir: PathBuf) -> TapConfig {
        TapConfig { dir, reconnect: RECONNECT_DELAY, ingest: IngestConfig::default() }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct VenueWants([bool; FeedVenue::ALL.len()]);

impl VenueWants {
    fn add(&mut self, venue: FeedVenue) {
        self.0[usize::from(venue.wire())] = true;
    }

    fn has(&self, venue: FeedVenue) -> bool {
        self.0[usize::from(venue.wire())]
    }

    fn any(&self) -> bool {
        self.0.contains(&true)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct StockWants {
    trades: bool,
    quote: VenueWants,
    book: VenueWants,
    program: bool,
    brokers: bool,
    after_hours: bool,
    expected: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Wanted {
    stocks: HashMap<String, StockWants>,
    indexes: HashSet<String>,
    vi: bool,
}

fn tap_serves(demand: &DemandKey) -> bool {
    match demand.channel {
        FeedChannel::Trades | FeedChannel::Book | FeedChannel::Quote | FeedChannel::Bars | FeedChannel::Program | FeedChannel::Brokers | FeedChannel::Index | FeedChannel::Vi | FeedChannel::AfterHours | FeedChannel::Expected => true,
        FeedChannel::Whales => false,
    }
}

impl Wanted {
    fn from_demand(desired: &BTreeSet<DemandKey>) -> Wanted {
        let mut wanted = Wanted::default();
        for demand in desired.iter().filter(|demand| tap_serves(demand)) {
            let symbol = demand.symbol.as_str();
            match demand.channel {
                FeedChannel::Index => {
                    if let Some(code) = symbol.strip_prefix("IDX:") {
                        wanted.indexes.insert(code.to_owned());
                    }
                }
                FeedChannel::Vi => wanted.vi = true,
                channel => {
                    let stock = wanted.stocks.entry(symbol.to_owned()).or_default();
                    match channel {
                        FeedChannel::Trades | FeedChannel::Bars => stock.trades = true,
                        FeedChannel::Quote => stock.quote.add(demand.venue),
                        FeedChannel::Book => stock.book.add(demand.venue),
                        FeedChannel::Program => stock.program = true,
                        FeedChannel::Brokers => stock.brokers = true,
                        FeedChannel::AfterHours => stock.after_hours = true,
                        FeedChannel::Expected => stock.expected = true,
                        _ => {}
                    }
                }
            }
        }
        wanted
    }

    fn wants(&self, kind: &str, item: &str) -> bool {
        let stock = |pick: fn(&StockWants) -> bool| self.stocks.get(item.strip_suffix("_AL").unwrap_or(item)).is_some_and(pick);
        match kind {
            "0B" => stock(|wants| wants.trades || wants.quote.any()),
            "0D" => stock(|wants| wants.book.any()),
            "0H" => stock(|wants| wants.book.any() || wants.trades || wants.expected),
            "0w" => stock(|wants| wants.program),
            "0F" => stock(|wants| wants.brokers),
            "0E" => stock(|wants| wants.after_hours),
            "0J" => self.indexes.contains(item),
            "1h" => self.vi,
            _ => false,
        }
    }

    fn wants_data(&self, data: &MarketData) -> bool {
        match data {
            MarketData::Trades { symbol, .. } | MarketData::Bars { symbol, .. } => self.stocks.get(symbol.as_str()).is_some_and(|wants| wants.trades),
            MarketData::Quote { symbol, venue, .. } => self.stocks.get(symbol.as_str()).is_some_and(|wants| wants.quote.has(*venue)),
            MarketData::Book { symbol, venue, .. } => self.stocks.get(symbol.as_str()).is_some_and(|wants| wants.book.has(*venue)),
            MarketData::Expected { symbol, .. } => self.stocks.get(symbol.as_str()).is_some_and(|wants| wants.expected),
            _ => true,
        }
    }
}

#[derive(Debug)]
struct Shared {
    wanted: Wanted,
    desired: BTreeSet<DemandKey>,
}

#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(borrow)]
    trnm: Cow<'a, str>,
    #[serde(borrow, default)]
    data: Vec<&'a RawValue>,
}

#[derive(Deserialize)]
struct Entry<'a> {
    #[serde(rename = "type", borrow)]
    kind: Cow<'a, str>,
    #[serde(borrow)]
    item: Cow<'a, str>,
    #[serde(borrow, default)]
    values: Option<&'a RawValue>,
}

enum BorrowedField<'a> {
    Str(Cow<'a, str>),
    Number(serde_json::Number),
    Other,
}

impl<'de> serde::Deserialize<'de> for BorrowedField<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct FieldVisitor;

        impl<'de> Visitor<'de> for FieldVisitor {
            type Value = BorrowedField<'de>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a string, number, or JSON value")
            }

            fn visit_borrowed_str<E: serde::de::Error>(self, v: &'de str) -> Result<Self::Value, E> {
                Ok(BorrowedField::Str(Cow::Borrowed(v)))
            }

            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(BorrowedField::Str(Cow::Owned(v.to_owned())))
            }

            fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(BorrowedField::Str(Cow::Owned(v)))
            }

            fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(BorrowedField::Number(v.into()))
            }

            fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(BorrowedField::Number(v.into()))
            }

            fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Ok(serde_json::Number::from_f64(v).map_or(BorrowedField::Other, BorrowedField::Number))
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(BorrowedField::Other)
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(BorrowedField::Other)
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(BorrowedField::Other)
            }

            fn visit_some<D2: Deserializer<'de>>(self, deserializer: D2) -> Result<Self::Value, D2::Error> {
                deserializer.deserialize_any(self)
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(BorrowedField::Other)
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(BorrowedField::Other)
            }
        }

        deserializer.deserialize_any(FieldVisitor)
    }
}

#[derive(Deserialize)]
#[serde(transparent)]
struct BorrowedKey<'a>(#[serde(borrow)] Cow<'a, str>);

struct BorrowedValues<'a>(Vec<(Cow<'a, str>, BorrowedField<'a>)>);

impl<'de> serde::Deserialize<'de> for BorrowedValues<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ValuesVisitor;

        impl<'de> Visitor<'de> for ValuesVisitor {
            type Value = BorrowedValues<'de>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a Kiwoom values map")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut items = Vec::with_capacity(map.size_hint().unwrap_or(0));
                while let Some((BorrowedKey(key), value)) = map.next_entry::<BorrowedKey<'de>, BorrowedField<'de>>()? {
                    if !matches!(value, BorrowedField::Other) {
                        items.push((key, value));
                    }
                }
                Ok(BorrowedValues(items))
            }
        }

        deserializer.deserialize_map(ValuesVisitor)
    }
}

impl FidText for BorrowedValues<'_> {
    fn fid(&self, fid: &str) -> Option<&str> {
        match &self.0.iter().rev().find(|(key, _)| key == fid)?.1 {
            BorrowedField::Str(text) => Some(text.as_ref()),
            _ => None,
        }
    }

    fn fid_text(&self, fid: &str) -> Option<Cow<'_, str>> {
        match &self.0.iter().rev().find(|(key, _)| key == fid)?.1 {
            BorrowedField::Str(text) => Some(Cow::Borrowed(text.as_ref())),
            BorrowedField::Number(number) => Some(Cow::Owned(number.to_string())),
            BorrowedField::Other => None,
        }
    }
}

#[cfg(test)]
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
struct TapParseCounts {
    envelope: u64,
    head: u64,
    value: u64,
    json_value: u64,
}

fn wanted_entries_counted<'a>(text: &'a str, wanted: &Wanted) -> (Vec<Entry<'a>>, u64, u64) {
    let Ok(envelope) = serde_json::from_str::<Envelope<'a>>(text) else { return (Vec::new(), 1, 0) };
    if envelope.trnm != "REAL" {
        return (Vec::new(), 1, 0);
    }
    let mut heads = 0u64;
    let picked = envelope
        .data
        .into_iter()
        .filter_map(|raw| {
            heads += 1;
            let entry = serde_json::from_str::<Entry<'_>>(raw.get()).ok()?;
            wanted.wants(&entry.kind, &entry.item).then_some(entry)
        })
        .collect();
    (picked, 1, heads)
}

#[cfg_attr(not(test), allow(dead_code))]
fn wanted_entries<'a>(text: &'a str, wanted: &Wanted) -> Vec<Entry<'a>> {
    wanted_entries_counted(text, wanted).0
}

fn received_at(recv_ms: i64) -> KstTime {
    KstTime::from_unix(recv_ms.div_euclid(1000))
}

struct Interpreter {
    normalizer: Normalizer,
    bars: BarWants,
    index_cumulative: HashMap<IndexCode, u64>,
    last_at: Option<KstTime>,
    #[cfg(test)]
    counts: TapParseCounts,
}

impl Interpreter {
    fn new() -> Interpreter {
        let bars = BarWants::default();
        Interpreter {
            normalizer: Normalizer::new(bars.clone(), NxtListing::default()),
            bars,
            index_cumulative: HashMap::new(),
            last_at: None,
            #[cfg(test)]
            counts: TapParseCounts::default(),
        }
    }

    fn advance(&mut self, at: KstTime) -> KstTime {
        let next = self.last_at.map_or(at, |seen| seen.max(at));
        self.last_at = Some(next);
        next
    }

    fn data(events: Vec<crate::engine::SessionEvent>) -> Vec<MarketData> {
        events.into_iter().filter_map(|event| if let crate::engine::SessionEvent::Data(data) = event { Some(data) } else { None }).collect()
    }

    fn frame(&mut self, text: &str, wanted: &Wanted, recv_ms: i64) -> Vec<MarketData> {
        let (entries, envelopes, heads) = wanted_entries_counted(text, wanted);
        #[cfg(test)]
        {
            self.counts.envelope += envelopes;
            self.counts.head += heads;
        }
        #[cfg(not(test))]
        let _ = (envelopes, heads);
        if entries.is_empty() {
            return Vec::new();
        }
        let at = self.advance(received_at(recv_ms));
        let mut out = Vec::new();
        for entry in entries {
            let Some(raw_values) = entry.values else {
                tracing::debug!("시세 탭 프레임 항목에 values가 없어 버린다");
                continue;
            };
            #[cfg(test)]
            {
                self.counts.value += 1;
            }
            let Ok(values) = serde_json::from_str::<BorrowedValues<'_>>(raw_values.get()) else { continue };
            let event = match parse_real_fields(&entry.kind, &entry.item, &values) {
                Ok(RealItem::Trade(tick)) => StreamEvent::Tick { tick, received_at: at },
                Ok(RealItem::Expected(quote)) => StreamEvent::Expected { quote, received_at: at },
                Ok(RealItem::Index { index, hhmmss, price, cumulative, change_centi }) => {
                    let before = self.index_cumulative.insert(index, cumulative);
                    let qty = before.map_or(0, |before| cumulative.saturating_sub(before));
                    let day = change_centi.map(|change_centi| DayTotals { change_centi, cumulative: Volume(cumulative), traded_million_won: None, open: None, high: None, low: None });
                    let tick = RealTick { symbol: Symbol::Index(index), hhmmss, price, qty: Volume(qty), exchange: None, day, strength_centi: None, same_time_ratio_centi: None, side: None };
                    StreamEvent::Tick { tick, received_at: at }
                }
                Ok(RealItem::Book(frame)) => {
                    for book in frame.books() {
                        out.extend(self.interpret(StreamEvent::Book { book: Box::new(*book), received_at: at }, wanted));
                    }
                    continue;
                }
                Ok(RealItem::Program(row)) => StreamEvent::Program { row, received_at: at },
                Ok(RealItem::Broker(snapshot)) => StreamEvent::Broker { snapshot, received_at: at },
                Ok(RealItem::AfterHours(totals)) => StreamEvent::AfterHours { totals, received_at: at },
                Ok(RealItem::Vi(alert)) => StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: at },
                Ok(_) => continue,
                Err(error) => {
                    tracing::debug!(%error, "시세 탭 프레임 항목을 읽지 못해 버린다");
                    continue;
                }
            };
            out.extend(self.interpret(event, wanted));
        }
        out
    }

    fn interpret(&mut self, event: StreamEvent, wanted: &Wanted) -> impl Iterator<Item = MarketData> {
        Self::data(self.normalizer.push(event)).into_iter().filter(|data| wanted.wants_data(data))
    }

    fn link_up(&mut self, recv_ms: i64) -> MarketData {
        let at = self.advance(received_at(recv_ms));
        self.index_cumulative.clear();
        let _ = self.normalizer.push(StreamEvent::Live { since: at });
        self.normalizer.vi_snapshot(at)
    }

    fn link_down(&mut self, recv_ms: i64) {
        let at = self.advance(received_at(recv_ms));
        self.index_cumulative.clear();
        let _ = self.normalizer.push(StreamEvent::Down { at });
    }

    fn reset(&mut self, at: KstTime) {
        self.index_cumulative.clear();
        let advanced = self.advance(at);
        let _ = self.normalizer.push(StreamEvent::Down { at: advanced });
    }

    fn settle(&mut self, clock_now: KstTime) -> Option<MarketData> {
        let now = self.advance(clock_now);
        self.normalizer.settle(now)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LinkPhase {
    WaitingLink,
    Live,
    Down,
}

#[derive(Debug, Clone, Default)]
pub struct TapKeyProgress {
    live: Option<bool>,
    applied: Option<Arc<Shared>>,
}

impl TapKeyProgress {
    pub fn live(&self) -> Option<bool> {
        self.live
    }

    pub fn applied_demand(&self) -> Option<&BTreeSet<DemandKey>> {
        self.applied.as_deref().map(|shared| &shared.desired)
    }
}

#[derive(Debug, Clone, Default)]
pub struct TapProgress {
    pub plan: Arc<TapPlan>,
    pub keys: BTreeMap<KeyName, TapKeyProgress>,
}

#[derive(Debug)]
enum KeyMsg {
    Socket(bool),
    Link(bool),
    ViSnapshot(MarketData),
    Data(MarketData),
    FrameEnd { received_at_ms: i64 },
}

enum ServeOutcome {
    Stop,
    Reconnect(&'static str),
}

struct KeyTask {
    name: KeyName,
    path: PathBuf,
    reconnect: Duration,
    clock: Clock,
    shared: watch::Receiver<Arc<Shared>>,
    progress: watch::Sender<TapProgress>,
    events: mpsc::Sender<(KeyName, KeyMsg)>,
}

impl KeyTask {
    fn report_applied(&self, applied: Option<Arc<Shared>>) {
        self.progress.send_if_modified(|progress| progress.keys.get_mut(&self.name).map(|key| key.applied = applied).is_some());
    }

    async fn send(&self, message: KeyMsg) -> bool {
        self.events.send((self.name.clone(), message)).await.is_ok()
    }

    async fn send_frame(&self, data: Vec<MarketData>, received_at_ms: i64) -> bool {
        if data.is_empty() {
            return true;
        }
        for data in data {
            if !self.send(KeyMsg::Data(data)).await {
                return false;
            }
        }
        self.send(KeyMsg::FrameEnd { received_at_ms }).await
    }

    async fn run(mut self) {
        let mut interpreter = Interpreter::new();
        let mut reconnect: Option<(&'static str, u64)> = None;
        loop {
            let Ok(stream) = UnixStream::connect(&self.path).await else {
                if let Some((_, attempts)) = &mut reconnect {
                    *attempts += 1;
                }
                sleep(self.reconnect).await;
                continue;
            };
            if let Some((reason, attempts)) = reconnect.take() {
                tracing::info!(key = %self.name.0, reason = %reason, attempts = attempts + 1, "시세 탭 소켓에 재연결했다");
            }
            if !self.send(KeyMsg::Socket(true)).await {
                return;
            }
            interpreter.reset(self.clock.now());
            let ServeOutcome::Reconnect(reason) = self.serve(stream, &mut interpreter).await else {
                return;
            };
            self.report_applied(None);
            reconnect = Some((reason, 0));
            if !self.send(KeyMsg::Socket(false)).await {
                return;
            }
            sleep(self.reconnect).await;
        }
    }

    async fn serve(&mut self, mut stream: UnixStream, interpreter: &mut Interpreter) -> ServeOutcome {
        let mut decoder = TapDecoder::default();
        let mut buffer = vec![0u8; READ_BYTES];
        let mut seen = self.shared.borrow_and_update().clone();
        interpreter.bars.replace(&seen.desired);
        self.report_applied(Some(seen.clone()));
        let mut next_tick = self.clock.now().plus_secs(VI_SETTLE_TICK_SECS);
        let mut phase = LinkPhase::WaitingLink;
        let mut down_at_ms = i64::MIN;
        loop {
            tokio::select! {
                changed = self.shared.changed() => {
                    if changed.is_err() {
                        return ServeOutcome::Stop;
                    }
                    seen = self.shared.borrow_and_update().clone();
                    interpreter.bars.replace(&seen.desired);
                    self.report_applied(Some(seen.clone()));
                }
                () = self.clock.sleep_until(next_tick) => {
                    let now = self.clock.now();
                    next_tick = now.plus_secs(VI_SETTLE_TICK_SECS);
                    if let Some(vi) = interpreter.settle(now) && phase == LinkPhase::Live && !self.send(KeyMsg::ViSnapshot(vi)).await {
                        return ServeOutcome::Stop;
                    }
                }
                read = stream.read(&mut buffer) => {
                    let count = match read {
                        Ok(0) => return ServeOutcome::Reconnect("eof"),
                        Err(_) => return ServeOutcome::Reconnect("read_error"),
                        Ok(count) => count,
                    };
                    let Ok(records) = decoder.push(&buffer[..count]) else {
                        tracing::warn!(key = %self.name.0, "시세 탭 레코드 형식이 틀려 연결을 다시 맺는다");
                        return ServeOutcome::Reconnect("corrupt_record");
                    };
                    for record in records {
                        match record.kind {
                            TapKind::Frame => {
                                if phase == LinkPhase::Down && record.recv_ms <= down_at_ms {
                                    continue;
                                }
                                if phase != LinkPhase::Live {
                                    phase = LinkPhase::Live;
                                    if !self.send(KeyMsg::Link(true)).await {
                                        return ServeOutcome::Stop;
                                    }
                                    let snapshot = interpreter.link_up(record.recv_ms);
                                    if !self.send(KeyMsg::ViSnapshot(snapshot)).await {
                                        return ServeOutcome::Stop;
                                    }
                                }
                                let output = match std::str::from_utf8(&record.payload) {
                                    Ok(text) => interpreter.frame(text, &seen.wanted, record.recv_ms),
                                    Err(_) => Vec::new(),
                                };
                                if !self.send_frame(output, record.recv_ms).await {
                                    return ServeOutcome::Stop;
                                }
                            }
                            TapKind::LinkUp => {
                                phase = LinkPhase::Live;
                                if !self.send(KeyMsg::Link(true)).await {
                                    return ServeOutcome::Stop;
                                }
                                let snapshot = interpreter.link_up(record.recv_ms);
                                if !self.send(KeyMsg::ViSnapshot(snapshot)).await {
                                    return ServeOutcome::Stop;
                                }
                            }
                            TapKind::LinkDown => {
                                phase = LinkPhase::Down;
                                down_at_ms = record.recv_ms;
                                if !self.send(KeyMsg::Link(false)).await {
                                    return ServeOutcome::Stop;
                                }
                                interpreter.link_down(record.recv_ms);
                            }
                        }
                    }
                }
            }
        }
    }
}

struct AbortOnDrop(JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[derive(Debug, Default, Clone, Copy)]
struct KeyState {
    socket: bool,
    live: Option<bool>,
}

impl KeyState {
    fn up(self) -> bool {
        self.socket && self.live == Some(true)
    }
}

struct Coordinator {
    config: TapConfig,
    clock: Clock,
    book: DemandBook,
    homes: HashMap<SymbolCode, KeyName>,
    index_home: Option<KeyName>,
    vi_home: Option<KeyName>,
    overrides: HashMap<SymbolCode, KeyName>,
    index_override: Option<KeyName>,
    vi_override: Option<KeyName>,
    states: BTreeMap<KeyName, KeyState>,
    tasks: BTreeMap<KeyName, AbortOnDrop>,
    announced: BTreeSet<DemandKey>,
    source_log: Option<SourceLogBatch>,
    shared: watch::Sender<Arc<Shared>>,
    progress: watch::Sender<TapProgress>,
    events: mpsc::Sender<(KeyName, KeyMsg)>,
    outlet: mpsc::Sender<IngestEvent>,
}

pub fn spawn_tap(config: TapConfig, clock: Clock, plan: watch::Receiver<Arc<TapPlan>>, outlet: mpsc::Sender<IngestEvent>) -> (mpsc::Sender<IngestCommand>, JoinHandle<()>, watch::Receiver<TapProgress>) {
    let (commands, command_rx) = mpsc::channel(COMMAND_BUFFER);
    let (events, event_rx) = mpsc::channel(SESSION_EVENT_BUFFER);
    let book = DemandBook::new(config.ingest.always.clone(), config.ingest.linger);
    let initial = Arc::new(Shared { wanted: Wanted::from_demand(&book.desired()), desired: book.desired() });
    let (shared, _) = watch::channel(initial);
    let (progress, progress_rx) = watch::channel(TapProgress::default());
    let coordinator = Coordinator {
        config,
        clock,
        book,
        homes: HashMap::new(),
        index_home: None,
        vi_home: None,
        overrides: HashMap::new(),
        index_override: None,
        vi_override: None,
        states: BTreeMap::new(),
        tasks: BTreeMap::new(),
        announced: BTreeSet::new(),
        source_log: None,
        shared,
        progress,
        events,
        outlet,
    };
    (commands, tokio::spawn(coordinator.run(command_rx, event_rx, plan)), progress_rx)
}

impl Coordinator {
    async fn run(mut self, mut commands: mpsc::Receiver<IngestCommand>, mut events: mpsc::Receiver<(KeyName, KeyMsg)>, mut plan: watch::Receiver<Arc<TapPlan>>) {
        let initial = plan.borrow_and_update().clone();
        self.apply_plan(&initial);
        self.reconcile().await;
        self.report_plan(initial);
        let mut plan_open = true;
        loop {
            let expiry = self.book.next_expiry();
            let source_flush = self.source_log.as_ref().map(SourceLogBatch::flush_at);
            tokio::select! {
                command = commands.recv() => match command {
                    Some(IngestCommand::Demand(demand)) => {
                        self.book.set_hub(demand.hub, demand.keys.into_iter().collect(), Instant::now());
                        self.reconcile().await;
                    }
                    Some(IngestCommand::HubGone(hub)) => {
                        self.book.drop_hub(hub, Instant::now());
                        self.reconcile().await;
                    }
                    None => {
                        self.flush_source_log();
                        return;
                    }
                },
                changed = plan.changed(), if plan_open => match changed {
                    Ok(()) => {
                        let next = plan.borrow_and_update().clone();
                        self.apply_plan(&next);
                        self.reconcile().await;
                        self.report_plan(next);
                    }
                    Err(_) => plan_open = false,
                },
                Some((name, message)) = events.recv() => self.on_key(name, message).await,
                () = sleep_until(expiry.unwrap_or_else(Instant::now)), if expiry.is_some() => {
                    if self.book.expire(Instant::now()) {
                        self.reconcile().await;
                    }
                }
                () = sleep_until(source_flush.unwrap_or_else(Instant::now)), if source_flush.is_some() => {
                    self.flush_source_log();
                }
            }
        }
    }

    fn apply_plan(&mut self, plan: &TapPlan) {
        self.homes.clear();
        self.overrides.clear();
        self.index_home = None;
        self.vi_home = None;
        self.index_override = None;
        self.vi_override = None;
        let names: BTreeSet<KeyName> = plan.keys.iter().filter(|key| is_valid_key_name(&key.name.0)).map(|key| key.name.clone()).collect();
        for key in plan.keys.iter().filter(|key| names.contains(&key.name)) {
            for stock in &key.stocks {
                self.homes.insert(stock.clone(), key.name.clone());
            }
            if key.carries_index {
                self.index_home = Some(key.name.clone());
            }
            if key.carries_vi {
                self.vi_home = Some(key.name.clone());
            }
        }
        self.tasks.retain(|name, _| names.contains(name));
        self.states.retain(|name, _| names.contains(name));
        self.progress.send_modify(|progress| progress.keys.retain(|name, _| names.contains(name)));
        for name in names {
            if self.tasks.contains_key(&name) {
                continue;
            }
            let task = KeyTask { name: name.clone(), path: socket_path(&self.config.dir, &name), reconnect: self.config.reconnect, clock: self.clock.clone(), shared: self.shared.subscribe(), progress: self.progress.clone(), events: self.events.clone() };
            self.states.insert(name.clone(), KeyState::default());
            self.progress.send_modify(|progress| {
                progress.keys.insert(name.clone(), TapKeyProgress::default());
            });
            self.tasks.insert(name, AbortOnDrop(tokio::spawn(task.run())));
        }
    }

    fn report_plan(&self, plan: Arc<TapPlan>) {
        self.progress.send_modify(|progress| progress.plan = plan);
    }

    fn report_live(&self, name: &KeyName) {
        let live = self.states.get(name).and_then(|state| state.live);
        self.progress.send_if_modified(|progress| progress.keys.get_mut(name).map(|key| key.live = live).is_some());
    }

    fn serving_key(&self, demand: &DemandKey) -> Option<&KeyName> {
        match demand.channel {
            FeedChannel::Vi => self.vi_override.as_ref().or(self.vi_home.as_ref()),
            FeedChannel::Index => self.index_override.as_ref().or(self.index_home.as_ref()),
            _ if tap_serves(demand) => self.overrides.get(&demand.symbol).or_else(|| self.homes.get(&demand.symbol)),
            _ => None,
        }
    }

    fn key_up(&self, name: &KeyName) -> bool {
        self.states.get(name).is_some_and(|state| state.up())
    }

    fn interrupted(&self, demand: &DemandKey) -> bool {
        self.serving_key(demand).is_none_or(|name| !self.key_up(name))
    }

    fn record_source_log(&mut self, key: &DemandKey, state: SourceState, serving: String) {
        let now = Instant::now();
        if self.source_log.as_ref().is_some_and(|batch| batch.flush_at() <= now) {
            self.flush_source_log();
        }
        let flush_at = now + SOURCE_LOG_WINDOW;
        self.source_log.get_or_insert_with(|| SourceLogBatch::new(flush_at)).push(key, state, serving);
    }

    fn flush_source_log(&mut self) {
        if let Some(batch) = self.source_log.take() {
            batch.emit();
        }
    }

    async fn emit(&mut self, key: DemandKey, state: SourceState) {
        let serving = self.serving_key(&key).map_or("none", |name| name.0.as_str()).to_owned();
        self.record_source_log(&key, state, serving);
        let _ = self.outlet.send(IngestEvent::Source { key, state }).await;
    }

    async fn reconcile(&mut self) {
        let desired = self.book.desired();
        self.shared.send_if_modified(|shared| {
            if shared.desired == desired {
                return false;
            }
            *shared = Arc::new(Shared { wanted: Wanted::from_demand(&desired), desired: desired.clone() });
            true
        });
        let gone: Vec<DemandKey> = self.announced.iter().filter(|key| !desired.contains(*key)).cloned().collect();
        for key in gone {
            self.announced.remove(&key);
            self.emit(key, SourceState::Restored).await;
        }
        for key in desired {
            let down = self.interrupted(&key);
            if down && self.announced.insert(key.clone()) {
                self.emit(key, SourceState::Interrupted).await;
            } else if !down && self.announced.remove(&key) {
                self.emit(key, SourceState::Restored).await;
            }
        }
    }

    async fn on_key(&mut self, name: KeyName, message: KeyMsg) {
        match message {
            KeyMsg::Socket(connected) => {
                if let Some(state) = self.states.get_mut(&name) {
                    *state = KeyState { socket: connected, live: None };
                }
                self.reconcile().await;
                self.report_live(&name);
            }
            KeyMsg::Link(live) => {
                if let Some(state) = self.states.get_mut(&name) {
                    state.live = Some(live);
                }
                self.reconcile().await;
                self.report_live(&name);
            }
            KeyMsg::ViSnapshot(data) => self.on_vi_snapshot(name, data).await,
            KeyMsg::Data(data) => self.on_data(name, data).await,
            KeyMsg::FrameEnd { received_at_ms } => {
                let _ = self.outlet.send(IngestEvent::FrameEnd { received_at_ms }).await;
            }
        }
    }

    async fn on_vi_snapshot(&mut self, name: KeyName, data: MarketData) {
        let key = data.key();
        if !self.shared.borrow().desired.contains(&key) {
            return;
        }
        if self.serving_key(&key) != Some(&name) || !self.key_up(&name) {
            return;
        }
        let _ = self.outlet.send(IngestEvent::Data { data }).await;
    }

    async fn on_data(&mut self, name: KeyName, data: MarketData) {
        let key = data.key();
        if !self.shared.borrow().desired.contains(&key) {
            return;
        }
        if self.serving_key(&key) != Some(&name) {
            if self.serving_key(&key).is_some_and(|owner| self.key_up(owner)) {
                return;
            }
            match key.channel {
                FeedChannel::Vi => self.vi_override = Some(name),
                FeedChannel::Index => self.index_override = Some(name),
                _ => {
                    self.overrides.insert(key.symbol.clone(), name);
                }
            }
            self.reconcile().await;
        }
        if self.announced.remove(&key) {
            self.emit(key, SourceState::Restored).await;
        }
        let _ = self.outlet.send(IngestEvent::Data { data }).await;
    }
}

#[cfg(test)]
mod tests;
