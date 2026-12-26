use std::collections::{BTreeMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::num::NonZeroUsize;
use std::process::{Child, ChildStdin, Command, ExitCode, Stdio};
use std::str::FromStr;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::serve::ListenerExt;
use contract::SymbolCode;
use contract::device::DeviceKeyFingerprint;
use contract::feed::{BookLevel, BookState, FeedBody, FeedChannel, FeedClientMessage, FeedFrame, FeedServerMessage, FeedVenue, FrameKind, PrintVenue, QuoteState, TradePrint, TradeSide};
use contract::ingest::{HubDemand, HubId, IngestEvent, MarketData};
use contract::ticket::{AccountId, Audience, TicketClaims, TicketHolder, TicketId, TicketSigner};
use feed_hub::{ConnectionLimits, HubConfig, HubHandle, SystemNow, router, spawn_hub};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{Semaphore, mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

const TICKET_SEED: [u8; 32] = [7; 32];
const KERNEL_TICKS_PER_SECOND: f64 = 100.0;
const INGEST_CHANNEL: usize = 4096;
const PACING_STEP: Duration = Duration::from_millis(1);
const CONNECTS_IN_FLIGHT: usize = 64;
const SPARE_DESCRIPTORS: usize = 64;
const READY_TIMEOUT: Duration = Duration::from_secs(180);
const DRAIN_MICROS: i64 = 2_000_000;
const START_LEAD_MICROS: i64 = 200_000;
const INGEST_THREAD: &str = "ingest";
const ISOLATED_HUB_THREAD: &str = "hub-task";
const DELIVERY_FLOOR: f64 = 0.999;
const RATE_FLOOR: f64 = 0.99;
const LATENCY_CEILING_MICROS: u64 = 1_000_000;
const CLIENT_SATURATION_SHARE: f64 = 0.7;
const CPU_EXHAUSTED_SHARE: f64 = 0.9;
const CONFLATION_FLOOR: f64 = 0.99;
const SUB_BUCKET_BITS: u32 = 5;

const USAGE: &str = "load [--connections N[,N...]] [--seconds S] [--warmup S] [--collected K] [--events-per-sec R] [--symbols-per-connection M] [--isolate-hub]";

type Outcome<T> = Result<T, String>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    connections: Vec<usize>,
    seconds: u32,
    warmup_seconds: u32,
    collected: u32,
    events_per_sec: u32,
    symbols_per_connection: u32,
    isolate_hub: bool,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings { connections: vec![300, 1_000, 3_000], seconds: 10, warmup_seconds: 3, collected: 2_000, events_per_sec: 2_000, symbols_per_connection: 20, isolate_hub: false }
    }
}

fn parsed<T: FromStr>(flag: &str, value: Option<&String>) -> Outcome<T> {
    value.and_then(|value| value.parse().ok()).ok_or_else(|| format!("{flag} 값이 잘못됐다\n{USAGE}"))
}

impl Settings {
    fn parse(arguments: &[String]) -> Outcome<Settings> {
        let mut settings = Settings::default();
        let mut rest = arguments.iter();
        while let Some(flag) = rest.next() {
            match flag.as_str() {
                "--connections" => {
                    let list: String = parsed(flag, rest.next())?;
                    settings.connections = list.split(',').map(|item| item.parse().map_err(|_| format!("--connections 값이 잘못됐다: {item}"))).collect::<Outcome<_>>()?;
                }
                "--seconds" => settings.seconds = parsed(flag, rest.next())?,
                "--warmup" => settings.warmup_seconds = parsed(flag, rest.next())?,
                "--collected" => settings.collected = parsed(flag, rest.next())?,
                "--events-per-sec" => settings.events_per_sec = parsed(flag, rest.next())?,
                "--symbols-per-connection" => settings.symbols_per_connection = parsed(flag, rest.next())?,
                "--isolate-hub" => settings.isolate_hub = true,
                _ => return Err(format!("모르는 인자: {flag}\n{USAGE}")),
            }
        }
        let positive = settings.seconds > 0 && settings.collected > 0 && settings.events_per_sec > 0 && settings.symbols_per_connection > 0 && !settings.connections.contains(&0);
        let within_quota = settings.symbols_per_connection <= settings.collected && settings.symbols_per_connection as usize <= feed_hub::DEFAULT_ACCOUNT_SYMBOLS;
        if !positive || !within_quota {
            return Err(format!("값은 양수여야 하고 연결당 종목은 수집 종목 수와 계정 한도({}) 안이어야 한다\n{USAGE}", feed_hub::DEFAULT_ACCOUNT_SYMBOLS));
        }
        Ok(settings)
    }

    fn arguments(&self, connections: usize) -> Vec<String> {
        let mut arguments = vec![
            "--connections".to_owned(),
            connections.to_string(),
            "--seconds".to_owned(),
            self.seconds.to_string(),
            "--warmup".to_owned(),
            self.warmup_seconds.to_string(),
            "--collected".to_owned(),
            self.collected.to_string(),
            "--events-per-sec".to_owned(),
            self.events_per_sec.to_string(),
            "--symbols-per-connection".to_owned(),
            self.symbols_per_connection.to_string(),
        ];
        if self.isolate_hub {
            arguments.push("--isolate-hub".to_owned());
        }
        arguments
    }

    fn lifetime(&self) -> Duration {
        READY_TIMEOUT + Duration::from_secs(u64::from(self.warmup_seconds) + u64::from(self.seconds) + 60)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct Window {
    start_micros: i64,
    end_micros: i64,
}

impl Window {
    fn contains(&self, micros: i64) -> bool {
        micros >= self.start_micros && micros < self.end_micros
    }
}

fn unix_micros() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_micros()).unwrap_or(i64::MAX))
}

fn sleep_until_micros(target: i64) {
    let remaining = u64::try_from(target - unix_micros()).unwrap_or(0);
    std::thread::sleep(Duration::from_micros(remaining));
}

fn code(symbol: u32) -> SymbolCode {
    SymbolCode::parse(&format!("{:06}", 100_000 + symbol)).expect("여섯 자리 종목 번호")
}

struct Popularity {
    cumulative: Vec<f64>,
}

impl Popularity {
    fn zipf(symbols: u32) -> Popularity {
        let mut total = 0.0;
        let cumulative = (1..=symbols)
            .map(|rank| {
                total += 1.0 / f64::from(rank);
                total
            })
            .collect();
        Popularity { cumulative }
    }

    fn pick(&self, unit: f64) -> u32 {
        let target = unit * self.cumulative.last().copied().unwrap_or(0.0);
        let index = self.cumulative.partition_point(|sum| *sum <= target);
        u32::try_from(index.min(self.cumulative.len() - 1)).expect("종목 수는 u32 안이다")
    }
}

fn split_mix(state: &mut u64) -> f64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut mixed = *state;
    mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    mixed ^= mixed >> 31;
    (mixed >> 11) as f64 / (1u64 << 53) as f64
}

struct Screen {
    focus: u32,
    watchlist: Vec<u32>,
}

impl Screen {
    fn of(connection: usize, popularity: &Popularity, symbols_per_connection: u32) -> Screen {
        let mut state = connection as u64;
        let mut chosen = Vec::new();
        let mut taken = HashSet::new();
        let wanted = symbols_per_connection as usize;
        for _ in 0..wanted * 50 {
            if chosen.len() == wanted {
                break;
            }
            let symbol = popularity.pick(split_mix(&mut state));
            if taken.insert(symbol) {
                chosen.push(symbol);
            }
        }
        let mut next = 0;
        while chosen.len() < wanted {
            if taken.insert(next) {
                chosen.push(next);
            }
            next += 1;
        }
        Screen { focus: chosen[0], watchlist: chosen }
    }

    fn subscriptions(&self) -> Vec<(FeedChannel, u32)> {
        let focus = [(FeedChannel::Trades, self.focus), (FeedChannel::Book, self.focus)];
        let list = self.watchlist.iter().flat_map(|symbol| [(FeedChannel::Quote, *symbol), (FeedChannel::Expected, *symbol)]);
        focus.into_iter().chain(list).collect()
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize)]
struct PerChannel<T> {
    trades: T,
    book: T,
    quote: T,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Histogram {
    buckets: BTreeMap<u32, u64>,
    count: u64,
    max_micros: u64,
}

impl Histogram {
    fn bucket(micros: u64) -> u32 {
        let exponent = (64 - micros.leading_zeros()).saturating_sub(SUB_BUCKET_BITS + 1);
        (exponent << SUB_BUCKET_BITS) + u32::try_from(micros >> exponent).expect("버킷 안 값은 작다")
    }

    fn upper_bound(bucket: u32) -> u64 {
        let exponent = (bucket >> SUB_BUCKET_BITS).saturating_sub(1);
        let mantissa = u64::from(bucket - (exponent << SUB_BUCKET_BITS));
        ((mantissa + 1) << exponent) - 1
    }

    fn record(&mut self, micros: u64) {
        *self.buckets.entry(Self::bucket(micros)).or_default() += 1;
        self.count += 1;
        self.max_micros = self.max_micros.max(micros);
    }

    fn merge(&mut self, other: &Histogram) {
        for (bucket, count) in &other.buckets {
            *self.buckets.entry(*bucket).or_default() += count;
        }
        self.count += other.count;
        self.max_micros = self.max_micros.max(other.max_micros);
    }

    fn percentile(&self, share: f64) -> u64 {
        let target = (self.count as f64 * share).ceil() as u64;
        let mut seen = 0;
        for (bucket, count) in &self.buckets {
            seen += count;
            if seen >= target {
                return Self::upper_bound(*bucket).min(self.max_micros);
            }
        }
        0
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientReport {
    established: usize,
    connect_errors: usize,
    first_error: Option<String>,
    rejected_subscriptions: u64,
    premature_closes: BTreeMap<String, usize>,
    frames: u64,
    payload_bytes: u64,
    delivered: PerChannel<u64>,
    resnapshots: u64,
    latency: Histogram,
}

impl ClientReport {
    fn merge(&mut self, other: ClientReport) {
        self.established += other.established;
        self.connect_errors += other.connect_errors;
        self.first_error = self.first_error.take().or(other.first_error);
        self.rejected_subscriptions += other.rejected_subscriptions;
        for (reason, count) in other.premature_closes {
            *self.premature_closes.entry(reason).or_default() += count;
        }
        self.frames += other.frames;
        self.payload_bytes += other.payload_bytes;
        self.delivered.trades += other.delivered.trades;
        self.delivered.book += other.delivered.book;
        self.delivered.quote += other.delivered.quote;
        self.resnapshots += other.resnapshots;
        self.latency.merge(&other.latency);
    }

    fn observe(&mut self, bytes: &[u8], window: Window) {
        let received = unix_micros();
        let Ok(frame) = FeedFrame::decode(bytes) else {
            self.first_error.get_or_insert_with(|| "프레임 해석 실패".to_owned());
            *self.premature_closes.entry("decode_error".to_owned()).or_default() += 1;
            return;
        };
        if window.contains(received) {
            self.frames += 1;
            self.payload_bytes += bytes.len() as u64;
        }
        if frame.kind == FrameKind::Snapshot {
            if window.contains(received) {
                self.resnapshots += 1;
            }
            return;
        }
        let mut arrived = |sent: i64| {
            let counted = window.contains(sent);
            if counted {
                self.latency.record(u64::try_from(received - sent).unwrap_or(0));
            }
            u64::from(counted)
        };
        match &frame.body {
            FeedBody::Trades(prints) => self.delivered.trades += prints.iter().map(|print| arrived(print.at_ms)).sum::<u64>(),
            FeedBody::Book(book) => self.delivered.book += arrived(book.at_ms),
            FeedBody::Quote(quote) => self.delivered.quote += arrived(quote.at_ms),
            _ => {}
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubReport {
    market_events_sent: u64,
    expected_deliveries: PerChannel<u64>,
    frames_dropped_or_conflated: u64,
    received_to_queued_over_200_ms: u64,
    queued_to_written_over_200_ms: u64,
}

struct Generator {
    ingest: mpsc::Sender<IngestEvent>,
    popularity: Popularity,
}

enum Tick {
    Trade,
    Book,
}

impl Generator {
    fn send(&self, data: MarketData, at_micros: i64) -> bool {
        self.ingest.blocking_send(IngestEvent::Data { data }).is_ok() && self.ingest.blocking_send(IngestEvent::FrameEnd { received_at_ms: at_micros / 1_000 }).is_ok()
    }

    fn emit(&self, tick: &Tick, symbol: u32, at_micros: i64) -> bool {
        let venue = FeedVenue::Combined;
        let price = 10_000 + symbol;
        match tick {
            Tick::Trade => {
                let print = TradePrint { at_ms: at_micros, price, quantity: 3, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None };
                let quote = QuoteState { at_ms: at_micros, price, previous_close: 10_000, open: price, high: price, low: price, volume: 1_000, traded_won: 10_000_000 };
                self.send(MarketData::Trades { symbol: code(symbol), venue, prints: vec![print] }, at_micros) && self.send(MarketData::Quote { symbol: code(symbol), venue, state: quote }, at_micros)
            }
            Tick::Book => {
                let levels: Vec<BookLevel> = (0..10).map(|level| BookLevel { price: price + level, quantity: 100 }).collect();
                let state = BookState { at_ms: at_micros, asks: levels.clone(), bids: levels, total_ask_quantity: 1_000, total_bid_quantity: 1_000, expected: None, extracted_range: None };
                self.send(MarketData::Book { symbol: code(symbol), venue, state }, at_micros)
            }
        }
    }

    fn run(self, settings: &Settings, connections: usize, window: Window, hub: &HubHandle) -> HubReport {
        for symbol in 0..settings.collected {
            if !(self.emit(&Tick::Trade, symbol, 0) && self.emit(&Tick::Book, symbol, 0)) {
                return HubReport::default();
            }
        }
        let mut focus_watchers = vec![0u64; settings.collected as usize];
        let mut list_watchers = vec![0u64; settings.collected as usize];
        for connection in 0..connections {
            let screen = Screen::of(connection, &self.popularity, settings.symbols_per_connection);
            focus_watchers[screen.focus as usize] += 1;
            for symbol in screen.watchlist {
                list_watchers[symbol as usize] += 1;
            }
        }
        let stats = hub.stats();
        let mut report = HubReport::default();
        let mut before = None;
        let interval_micros = 1_000_000.0 / f64::from(settings.events_per_sec);
        let started = unix_micros();
        let mut sequence = 0u64;
        loop {
            let now = unix_micros();
            if now >= window.start_micros && before.is_none() {
                before = Some(stats.status());
            }
            if now >= window.end_micros {
                break;
            }
            let due = started + (sequence as f64 * interval_micros) as i64;
            if due > now || due >= window.end_micros {
                std::thread::sleep(PACING_STEP);
                continue;
            }
            let unit = (sequence as f64 * 0.618_033_988_749_895).fract();
            let symbol = self.popularity.pick(unit);
            let tick = if sequence.is_multiple_of(2) { Tick::Trade } else { Tick::Book };
            if !self.emit(&tick, symbol, due) {
                return report;
            }
            if window.contains(due) {
                report.market_events_sent += 1;
                let slot = symbol as usize;
                match tick {
                    Tick::Trade => {
                        report.expected_deliveries.trades += focus_watchers[slot];
                        report.expected_deliveries.quote += list_watchers[slot];
                    }
                    Tick::Book => report.expected_deliveries.book += focus_watchers[slot],
                }
            }
            sequence += 1;
        }
        let after = stats.status();
        if let Some(before) = before {
            let slow = |latency: &contract::ops::OpsFeedLatency| latency.within_1000_ms + latency.slower;
            report.frames_dropped_or_conflated = after.frames_dropped - before.frames_dropped;
            report.received_to_queued_over_200_ms = slow(&after.received_to_queued) - slow(&before.received_to_queued);
            report.queued_to_written_over_200_ms = slow(&after.queued_to_written) - slow(&before.queued_to_written);
        }
        report
    }
}

fn say(line: &str) -> Outcome<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}").and_then(|()| out.flush()).map_err(|error| format!("stdout에 쓰지 못했다: {error}"))
}

fn report<T: Serialize>(tag: &str, body: &T) -> Outcome<()> {
    say(&format!("{tag} {}", serde_json::to_string(body).map_err(|error| error.to_string())?))
}

fn parent_lines(lifetime: Duration) -> mpsc::UnboundedReceiver<String> {
    let (lines, receiver) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if lines.send(line).is_err() {
                return;
            }
        }
        std::process::exit(0);
    });
    std::thread::spawn(move || {
        std::thread::sleep(lifetime);
        eprintln!("자식 프로세스 수명 {lifetime:?}을 넘겨 끝낸다");
        std::process::exit(1);
    });
    receiver
}

async fn next_window(lines: &mut mpsc::UnboundedReceiver<String>) -> Outcome<Window> {
    let line = lines.recv().await.ok_or("부모가 끊겼다")?;
    serde_json::from_str(&line).map_err(|error| error.to_string())
}

fn signer() -> Outcome<TicketSigner> {
    TicketSigner::from_seed(&TICKET_SEED).map_err(|error| format!("티켓 서명 키: {error:?}"))
}

fn start_hub(isolated: bool, ingest: mpsc::Receiver<IngestEvent>, demand: mpsc::Sender<HubDemand>) -> Outcome<HubHandle> {
    let config = HubConfig::default();
    let id = HubId(1);
    if !isolated {
        return Ok(spawn_hub(id, config, ingest, demand).0);
    }
    let (handles, handle) = channel();
    std::thread::Builder::new()
        .name(ISOLATED_HUB_THREAD.to_owned())
        .spawn(move || {
            let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
            runtime.block_on(async move {
                let (hub, task) = spawn_hub(id, config, ingest, demand);
                let _ = handles.send(hub);
                let _ = task.await;
            });
        })
        .map_err(|error| error.to_string())?;
    handle.recv().map_err(|_| "허브 스레드가 시작하지 못했다".to_owned())
}

async fn hub_role(settings: Settings) -> Outcome<()> {
    let connections = settings.connections[0];
    let mut lines = parent_lines(settings.lifetime());
    let (ingest, ingest_rx) = mpsc::channel(INGEST_CHANNEL);
    let (demand_tx, mut demand_rx) = mpsc::channel(INGEST_CHANNEL);
    tokio::spawn(async move { while demand_rx.recv().await.is_some() {} });
    let hub = start_hub(settings.isolate_hub, ingest_rx, demand_tx)?;
    if !hub.send_collected(Arc::new((0..settings.collected).map(code).collect())).await {
        return Err("허브가 수집 종목을 받지 않았다".to_owned());
    }
    let limit = NonZeroUsize::new(connections).ok_or("연결 수는 1 이상이다")?;
    let limits = ConnectionLimits { max_connections: limit, ..ConnectionLimits::default() };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|error| error.to_string())?;
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    let listener = listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            eprintln!("TCP_NODELAY를 켜지 못했다: {error}");
        }
    });
    let app = router(hub.clone(), signer()?.public_key(), SystemNow, limits);
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, app).await {
            eprintln!("서버가 멈췄다: {error}");
        }
    });
    say(&format!("ready {address}"))?;
    let window = next_window(&mut lines).await?;
    let generator = Generator { ingest, popularity: Popularity::zipf(settings.collected) };
    let (done, finished) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name(INGEST_THREAD.to_owned())
        .spawn(move || {
            let outcome = generator.run(&settings, connections, window, &hub);
            let _ = done.send(outcome);
            std::thread::sleep(settings.lifetime());
        })
        .map_err(|error| error.to_string())?;
    let outcome = finished.await.map_err(|_| "시세 생성 스레드가 죽었다")?;
    report("report", &outcome)?;
    while lines.recv().await.is_some() {}
    Ok(())
}

async fn client(index: usize, url: String, symbols_per_connection: u32, popularity: Arc<Popularity>, connects: Arc<Semaphore>, ready: mpsc::Sender<()>, mut window: watch::Receiver<Option<Window>>) -> ClientReport {
    let mut report = ClientReport::default();
    let screen = Screen::of(index, &popularity, symbols_per_connection);
    let opened = {
        let _permit = connects.acquire().await;
        open(index, &url, &screen).await
    };
    let mut socket = match opened {
        Ok((socket, rejected)) => {
            report.established = 1;
            report.rejected_subscriptions = rejected;
            socket
        }
        Err(error) => {
            report.connect_errors = 1;
            report.first_error = Some(error);
            let _ = ready.send(()).await;
            return report;
        }
    };
    let _ = ready.send(()).await;
    drop(ready);
    let mut measured = Window { start_micros: i64::MAX, end_micros: i64::MAX };
    let deadline = tokio::time::sleep(Duration::from_secs(24 * 3600));
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return report,
            changed = window.changed(), if measured.start_micros == i64::MAX => {
                if changed.is_err() {
                    return report;
                }
                let Some(next) = *window.borrow() else { continue };
                measured = next;
                let remaining = u64::try_from(next.end_micros + DRAIN_MICROS - unix_micros()).unwrap_or(0);
                deadline.as_mut().reset(tokio::time::Instant::now() + Duration::from_micros(remaining));
            }
            message = socket.next() => {
                let reason = match message {
                    Some(Ok(Message::Binary(bytes))) => {
                        report.observe(&bytes, measured);
                        continue;
                    }
                    Some(Ok(Message::Close(frame))) => frame.map_or_else(|| "close".to_owned(), |frame| format!("{} {}", u16::from(frame.code), frame.reason)),
                    Some(Ok(_)) => continue,
                    Some(Err(error)) => format!("read_error: {error}"),
                    None => "eof".to_owned(),
                };
                *report.premature_closes.entry(reason).or_default() += 1;
                return report;
            }
        }
    }
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn open(index: usize, url: &str, screen: &Screen) -> Outcome<(Socket, u64)> {
    let mut account = [0; 16];
    account[..8].copy_from_slice(&(index as u64 + 1).to_le_bytes());
    let holder = TicketHolder::Account { account: AccountId::from_bytes(account), device_key: DeviceKeyFingerprint::from_bytes([2; 32]) };
    let claims = TicketClaims::new(Audience::Rt, holder, TicketId::from_bytes(account), unix_micros() / 1_000_000).map_err(|error| format!("티켓: {error:?}"))?;
    let ticket = signer()?.sign(&claims);
    let (mut socket, _) = tokio_tungstenite::connect_async(format!("{url}/v1/feed?ticket={ticket}")).await.map_err(|error| format!("연결: {error}"))?;
    let subscriptions = screen.subscriptions();
    for (channel, symbol) in &subscriptions {
        let subscribe = FeedClientMessage::Subscribe { channel: *channel, venue: FeedVenue::Combined, symbol: code(*symbol), resume_after: None, resume_epoch: None };
        let text = serde_json::to_string(&subscribe).map_err(|error| error.to_string())?;
        socket.feed(Message::Text(text.into())).await.map_err(|error| format!("구독 전송: {error}"))?;
    }
    socket.flush().await.map_err(|error| format!("구독 전송: {error}"))?;
    let mut answered = 0;
    let mut rejected = 0;
    while answered < subscriptions.len() {
        let message = tokio::time::timeout(Duration::from_secs(60), socket.next()).await.map_err(|_| "구독 답이 60초 안에 오지 않았다".to_owned())?;
        match message {
            Some(Ok(Message::Text(text))) => match serde_json::from_str::<FeedServerMessage>(&text) {
                Ok(FeedServerMessage::Subscribed { .. }) => answered += 1,
                Ok(FeedServerMessage::Rejected { .. }) => {
                    answered += 1;
                    rejected += 1;
                }
                Ok(_) => {}
                Err(error) => return Err(format!("서버 메시지 해석: {error}")),
            },
            Some(Ok(Message::Close(frame))) => return Err(format!("구독 중 닫힘: {frame:?}")),
            Some(Ok(_)) => {}
            Some(Err(error)) => return Err(format!("구독 답 읽기: {error}")),
            None => return Err("구독 중 끊김".to_owned()),
        }
    }
    Ok((socket, rejected))
}

async fn clients_role(settings: Settings, address: String) -> Outcome<()> {
    let connections = settings.connections[0];
    let mut lines = parent_lines(settings.lifetime());
    let popularity = Arc::new(Popularity::zipf(settings.collected));
    let connects = Arc::new(Semaphore::new(CONNECTS_IN_FLIGHT));
    let (ready, mut readied) = mpsc::channel(connections);
    let (windows, window) = watch::channel(None);
    let url = format!("ws://{address}");
    let tasks: Vec<_> = (0..connections)
        .map(|index| tokio::spawn(client(index, url.clone(), settings.symbols_per_connection, popularity.clone(), connects.clone(), ready.clone(), window.clone())))
        .collect();
    drop(ready);
    for _ in 0..connections {
        readied.recv().await.ok_or("연결 작업이 죽었다")?;
    }
    say("ready clients")?;
    let next = next_window(&mut lines).await?;
    windows.send(Some(next)).map_err(|_| "남은 연결이 없다")?;
    let mut total = ClientReport::default();
    for task in tasks {
        total.merge(task.await.map_err(|error| error.to_string())?);
    }
    report("report", &total)?;
    while lines.recv().await.is_some() {}
    Ok(())
}

struct Worker {
    name: &'static str,
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
}

impl Worker {
    fn spawn(name: &'static str, arguments: &[String]) -> Outcome<Worker> {
        let program = std::env::current_exe().map_err(|error| error.to_string())?;
        let mut child = Command::new(program).args(arguments).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().map_err(|error| format!("{name}을 띄우지 못했다: {error}"))?;
        let stdin = child.stdin.take().ok_or("stdin")?;
        let stdout = child.stdout.take().ok_or("stdout")?;
        let (sender, lines) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if sender.send(line).is_err() {
                    return;
                }
            }
        });
        Ok(Worker { name, child, stdin, lines })
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    fn expect(&mut self, tag: &str, timeout: Duration) -> Outcome<String> {
        let line = self.lines.recv_timeout(timeout).map_err(|error| format!("{} 프로세스가 {tag}를 보내지 않았다 ({error}, 상태 {:?})", self.name, self.child.try_wait()))?;
        line.strip_prefix(tag).map(|rest| rest.trim().to_owned()).ok_or_else(|| format!("{} 프로세스의 뜻밖의 줄: {line}", self.name))
    }

    fn start(&mut self, window: Window) -> Outcome<()> {
        let line = serde_json::to_string(&window).map_err(|error| error.to_string())?;
        writeln!(self.stdin, "{line}").and_then(|()| self.stdin.flush()).map_err(|error| format!("{}에 쓰지 못했다: {error}", self.name))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Usage {
    total_ticks: u64,
    threads: BTreeMap<u32, (String, u64)>,
}

fn stat_ticks(path: &str) -> Option<(String, u64)> {
    let stat = std::fs::read_to_string(path).ok()?;
    let (head, tail) = stat.rsplit_once(')')?;
    let name = head.split_once('(')?.1.to_owned();
    let fields: Vec<&str> = tail.split_whitespace().collect();
    let user: u64 = fields.get(11)?.parse().ok()?;
    let system: u64 = fields.get(12)?.parse().ok()?;
    Some((name, user + system))
}

impl Usage {
    fn of(pid: u32) -> Outcome<Usage> {
        let gone = || format!("프로세스 {pid}의 /proc을 읽지 못했다");
        let total_ticks = stat_ticks(&format!("/proc/{pid}/stat")).ok_or_else(gone)?.1;
        let threads = std::fs::read_dir(format!("/proc/{pid}/task"))
            .map_err(|_| gone())?
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let thread: u32 = entry.file_name().to_str()?.parse().ok()?;
                Some((thread, stat_ticks(&format!("/proc/{pid}/task/{thread}/stat"))?))
            })
            .collect();
        Ok(Usage { total_ticks, threads })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Cpu {
    process_percent: f64,
    ingest_thread_percent: f64,
    limiting_thread: String,
    limiting_thread_percent: f64,
}

impl Cpu {
    fn between(before: &Usage, after: &Usage, seconds: f64) -> Cpu {
        let percent = |ticks: u64| ticks as f64 / KERNEL_TICKS_PER_SECOND / seconds * 100.0;
        let mut ingest = 0;
        let mut busiest = (String::new(), 0);
        let mut hub_task = None;
        for (thread, (name, ticks)) in &after.threads {
            let spent = ticks - before.threads.get(thread).map_or(0, |(_, ticks)| *ticks);
            if name == ISOLATED_HUB_THREAD {
                hub_task = Some((name.clone(), spent));
            }
            if name == INGEST_THREAD {
                ingest = spent;
            } else if spent >= busiest.1 {
                busiest = (name.clone(), spent);
            }
        }
        let busiest = hub_task.unwrap_or(busiest);
        Cpu { process_percent: percent(after.total_ticks - before.total_ticks), ingest_thread_percent: percent(ingest), limiting_thread: busiest.0, limiting_thread_percent: percent(busiest.1) }
    }
}

fn resident_mib(pid: u32) -> Outcome<f64> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).map_err(|error| error.to_string())?;
    let kib: f64 = status.lines().find_map(|line| line.strip_prefix("VmRSS:")).and_then(|rest| rest.trim().trim_end_matches("kB").trim().parse().ok()).ok_or("VmRSS가 없다")?;
    Ok(kib / 1024.0)
}

fn open_descriptors(pid: u32) -> Outcome<usize> {
    Ok(std::fs::read_dir(format!("/proc/{pid}/fd")).map_err(|error| error.to_string())?.count())
}

fn descriptor_limit() -> Outcome<usize> {
    let limits = std::fs::read_to_string("/proc/self/limits").map_err(|error| error.to_string())?;
    let soft = limits.lines().find_map(|line| line.strip_prefix("Max open files")).and_then(|rest| rest.split_whitespace().next()).ok_or("열 수 있는 파일 수를 읽지 못했다")?;
    Ok(soft.parse().unwrap_or(usize::MAX))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Measurement {
    connections: usize,
    settings: Settings,
    cores: usize,
    hub_cpu: Cpu,
    client_cpu: Cpu,
    hub_rss_idle_mib: f64,
    hub_rss_end_mib: f64,
    hub_open_descriptors: usize,
    hub: HubReport,
    clients: ClientReport,
}

impl Measurement {
    fn seconds(&self) -> f64 {
        f64::from(self.settings.seconds)
    }

    fn rate_achieved(&self) -> f64 {
        self.hub.market_events_sent as f64 / (f64::from(self.settings.events_per_sec) * self.seconds())
    }

    fn trades_delivered(&self) -> f64 {
        self.clients.delivered.trades as f64 / self.hub.expected_deliveries.trades.max(1) as f64
    }

    fn latest_delivered(&self) -> f64 {
        let delivered = self.clients.delivered.book + self.clients.delivered.quote;
        let expected = self.hub.expected_deliveries.book + self.hub.expected_deliveries.quote;
        delivered as f64 / expected.max(1) as f64
    }

    fn problems(&self) -> Vec<&'static str> {
        let closes: usize = self.clients.premature_closes.values().sum();
        let checks = [
            (self.clients.established < self.connections, "연결 실패"),
            (self.clients.rejected_subscriptions > 0, "구독 거절"),
            (closes > 0, "중간 끊김"),
            (self.rate_achieved() < RATE_FLOOR, "시세 유입 밀림"),
            (self.trades_delivered() < DELIVERY_FLOOR, "체결 누락"),
            (self.latest_delivered() < CONFLATION_FLOOR, "호가·현재가 합쳐짐"),
            (self.clients.latency.count == 0, "지연 표본 없음"),
            (self.clients.latency.percentile(0.99) > LATENCY_CEILING_MICROS, "p99 1초 초과"),
            (self.client_cpu.process_percent > CLIENT_SATURATION_SHARE * 100.0 * self.cores as f64, "클라이언트 CPU 포화(결과 못 믿음)"),
            (self.hub_cpu.process_percent + self.client_cpu.process_percent > CPU_EXHAUSTED_SHARE * 100.0 * self.cores as f64, "허브+클라가 CPU 한도를 다 씀(결과 못 믿음)"),
        ];
        checks.into_iter().filter(|(failed, _)| *failed).map(|(_, problem)| problem).collect()
    }

    fn row(&self) -> String {
        let millis = |micros: u64| micros as f64 / 1_000.0;
        let closes: usize = self.clients.premature_closes.values().sum();
        let problems = self.problems();
        let verdict = if problems.is_empty() { "정상".to_owned() } else { format!("과부하/실패: {}", problems.join(", ")) };
        format!(
            "| {} | {} | {} | {} | {:.0} ({:.1}%) | {:.0} | {:.2} | {:.2} / {:.2} / {:.2} | {:.2}% | {:.1}% | {:.0} ({:.0}) | {} {:.0} | {:.0} | {:.1} / {:.1} | {} | {} |",
            self.connections,
            self.clients.established,
            self.clients.connect_errors,
            closes,
            self.hub.market_events_sent as f64 / self.seconds(),
            self.rate_achieved() * 100.0,
            self.clients.frames as f64 / self.seconds(),
            self.clients.payload_bytes as f64 / self.seconds() / 1e6,
            millis(self.clients.latency.percentile(0.50)),
            millis(self.clients.latency.percentile(0.99)),
            millis(self.clients.latency.max_micros),
            self.trades_delivered() * 100.0,
            self.latest_delivered() * 100.0,
            self.hub_cpu.process_percent,
            self.hub_cpu.process_percent - self.hub_cpu.ingest_thread_percent,
            self.hub_cpu.limiting_thread,
            self.hub_cpu.limiting_thread_percent,
            self.client_cpu.process_percent,
            self.hub_rss_idle_mib,
            self.hub_rss_end_mib,
            self.hub_open_descriptors,
            verdict,
        )
    }
}

const HEADER: &str = "| N | 연결 | 연결 오류 | 중간 끊김 | 시세/s (목표 대비) | 프레임/s | MB/s | 지연 ms p50 / p99 / max | 체결 전달 | 호가·현재가 전달(합쳐지면 100% 미만) | 허브 CPU% (생성 제외) | 허브 태스크(격리 때) 또는 가장 바쁜 스레드 % | 클라 CPU% | 허브 RSS MiB 유휴 / 끝 | 허브 fd | 판정 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|";

fn measure(settings: &Settings, connections: usize) -> Outcome<Measurement> {
    let limit = descriptor_limit()?;
    let needed = connections + SPARE_DESCRIPTORS;
    if limit < needed {
        return Err(format!("열 수 있는 파일이 모자란다: 연결 {connections}개에 {needed}개가 필요한데 한도는 {limit}개다. 부르는 쪽에서 `ulimit -n`을 올린다"));
    }
    let arguments = |role: &str, extra: Option<&str>| {
        let mut all = vec![role.to_owned()];
        all.extend(extra.map(str::to_owned));
        all.extend(settings.arguments(connections));
        all
    };
    let mut hub = Worker::spawn("hub", &arguments("hub", None))?;
    let address = hub.expect("ready", READY_TIMEOUT)?;
    let mut clients = Worker::spawn("clients", &arguments("clients", Some(&address)))?;
    clients.expect("ready", READY_TIMEOUT)?;
    std::thread::sleep(Duration::from_secs(1));
    let hub_rss_idle_mib = resident_mib(hub.pid())?;
    let start_micros = unix_micros() + START_LEAD_MICROS + i64::from(settings.warmup_seconds) * 1_000_000;
    let window = Window { start_micros, end_micros: start_micros + i64::from(settings.seconds) * 1_000_000 };
    clients.start(window)?;
    hub.start(window)?;
    sleep_until_micros(window.start_micros);
    let sampled_from = unix_micros();
    let (hub_before, clients_before) = (Usage::of(hub.pid())?, Usage::of(clients.pid())?);
    sleep_until_micros(window.end_micros);
    let sampled = (unix_micros() - sampled_from) as f64 / 1e6;
    let (hub_after, clients_after) = (Usage::of(hub.pid())?, Usage::of(clients.pid())?);
    let hub_rss_end_mib = resident_mib(hub.pid())?;
    let hub_open_descriptors = open_descriptors(hub.pid())?;
    let decode = |error: serde_json::Error| format!("자식 보고 해석: {error}");
    let client_report: ClientReport = serde_json::from_str(&clients.expect("report", Duration::from_secs(60))?).map_err(decode)?;
    let hub_report: HubReport = serde_json::from_str(&hub.expect("report", Duration::from_secs(60))?).map_err(decode)?;
    Ok(Measurement {
        connections,
        settings: settings.clone(),
        cores: std::thread::available_parallelism().map_or(1, NonZeroUsize::get),
        hub_cpu: Cpu::between(&hub_before, &hub_after, sampled),
        client_cpu: Cpu::between(&clients_before, &clients_after, sampled),
        hub_rss_idle_mib,
        hub_rss_end_mib,
        hub_open_descriptors,
        hub: hub_report,
        clients: client_report,
    })
}

fn parent_role(settings: &Settings) -> Outcome<()> {
    let mut results = Vec::new();
    for &connections in &settings.connections {
        eprintln!("N={connections} 측정 중");
        results.push(measure(settings, connections)?);
    }
    say(HEADER)?;
    for result in &results {
        say(&result.row())?;
    }
    say("")?;
    for result in &results {
        let mut json = serde_json::to_value(result).map_err(|error| error.to_string())?;
        if let Some(latency) = json.pointer_mut("/clients/latency").and_then(serde_json::Value::as_object_mut) {
            latency.remove("buckets");
            latency.insert("p50Micros".to_owned(), result.clients.latency.percentile(0.50).into());
            latency.insert("p99Micros".to_owned(), result.clients.latency.percentile(0.99).into());
        }
        say(&json.to_string())?;
    }
    Ok(())
}

fn on_runtime(role: impl Future<Output = Outcome<()>>) -> Outcome<()> {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().map_err(|error| format!("런타임을 만들지 못했다: {error}"))?.block_on(role)
}

fn run(arguments: &[String]) -> Outcome<()> {
    match arguments.split_first() {
        Some((role, rest)) if role == "hub" => on_runtime(hub_role(Settings::parse(rest)?)),
        Some((role, rest)) if role == "clients" => {
            let (address, rest) = rest.split_first().ok_or("허브 주소가 없다")?;
            on_runtime(clients_role(Settings::parse(rest)?, address.clone()))
        }
        _ => parent_role(&Settings::parse(arguments)?),
    }
}

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match run(&arguments) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
