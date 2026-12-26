use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use browser_contract::UnixSeconds;
use browser_contract::market_overview::{GlobalIndexId, GlobalIndexQuote, UsIndexFuturesId, UsIndexFuturesQuote};
use domain::KstTime;
use market_time::Clock;
use serde::Serialize;
use serde::de::DeserializeOwned;
use shared_data::{DataKind, GlobalIndicesBody, Header, SNAPSHOT_EXTENSION, UsIndexFuturesBody, newest_file, read_snapshot, write_snapshot};
use tokio::sync::watch;

use crate::args::{ArgSpec, Arguments};
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::financials::config::official_or_loopback;
use crate::market_calendar::zone::{Zone, is_weekend};

pub mod yahoo;

use yahoo::{DEFAULT_YAHOO_BASE_URL, FUTURES, FetchError, Market, Reading, SPOTS, Target, YahooClient, rounded};

const USAGE: &str = "사용법: collector us-futures run [--data <폴더>] [--shared <폴더>] [--yahoo-base-url <주소>]";
const RUN_SPEC: ArgSpec = ArgSpec { value_options: &["shared", "yahoo-base-url"], flag_options: &[] };
const POLL: Duration = Duration::from_secs(60);
const QUIET: Duration = Duration::from_secs(10 * 60);
const SPACING: Duration = Duration::from_secs(1);
const FIRST_BACKOFF: Duration = Duration::from_secs(2 * 60);
const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);
const QUIET_AFTER_SECS: i64 = 30 * 60;
const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq)]
struct Quoted {
    price: f64,
    change: f64,
    change_rate: f64,
    as_of: UnixSeconds,
}

impl Quoted {
    fn against(reading: Reading, base: f64) -> Quoted {
        let change = reading.price - base;
        Quoted { price: reading.price, change: rounded(change, 4), change_rate: rounded(change / base * 100.0, 4), as_of: reading.as_of }
    }

    fn known_base(self) -> Option<f64> {
        (self.change != 0.0).then(|| rounded(self.price - self.change, 4))
    }
}

trait IndexId: Copy + Ord + 'static {
    const MARKET: Market;
    const KIND: DataKind;
    const TARGETS: &'static [Target<Self>];
    type Body: Serialize + DeserializeOwned;
    fn trades_off_session(self) -> bool;
    fn pack(quotes: &BTreeMap<Self, Quoted>) -> Self::Body;
    fn unpack(body: Self::Body) -> BTreeMap<Self, Quoted>;
}

impl IndexId for UsIndexFuturesId {
    const MARKET: Market = Market::Futures;
    const KIND: DataKind = DataKind::UsIndexFutures;
    const TARGETS: &'static [Target<Self>] = &FUTURES;
    type Body = UsIndexFuturesBody;

    fn trades_off_session(self) -> bool {
        false
    }

    fn pack(quotes: &BTreeMap<Self, Quoted>) -> UsIndexFuturesBody {
        let items = quotes.iter().map(|(&id, &Quoted { price, change, change_rate, as_of })| UsIndexFuturesQuote { id, price, change, change_rate, as_of }).collect();
        UsIndexFuturesBody { items }
    }

    fn unpack(body: UsIndexFuturesBody) -> BTreeMap<Self, Quoted> {
        body.items.into_iter().map(|quote| (quote.id, Quoted { price: quote.price, change: quote.change, change_rate: quote.change_rate, as_of: quote.as_of })).collect()
    }
}

impl IndexId for GlobalIndexId {
    const MARKET: Market = Market::Spot;
    const KIND: DataKind = DataKind::UsSpotIndices;
    const TARGETS: &'static [Target<Self>] = &SPOTS;
    type Body = GlobalIndicesBody;

    fn trades_off_session(self) -> bool {
        self == GlobalIndexId::Vix
    }

    fn pack(quotes: &BTreeMap<Self, Quoted>) -> GlobalIndicesBody {
        let items = quotes.iter().map(|(&id, &Quoted { price, change, change_rate, as_of })| GlobalIndexQuote { id, price, change, change_rate, as_of }).collect();
        GlobalIndicesBody { items }
    }

    fn unpack(body: GlobalIndicesBody) -> BTreeMap<Self, Quoted> {
        body.items.into_iter().map(|quote| (quote.id, Quoted { price: quote.price, change: quote.change, change_rate: quote.change_rate, as_of: quote.as_of })).collect()
    }
}

fn doubled(previous: Option<Duration>) -> Duration {
    previous.map_or(FIRST_BACKOFF, |previous| (previous * 2).min(MAX_BACKOFF))
}

fn later(at: KstTime, wait: Duration) -> KstTime {
    at.plus_secs(wait.as_secs() as i64)
}

fn spot_wait(newest: i64, now: KstTime) -> Duration {
    let (today, _) = Zone::NewYork.local(now);
    if is_weekend(today) {
        return QUIET;
    }
    let open = Zone::NewYork.time(today, 9, 30);
    if now < open {
        return QUIET.min(Duration::from_secs((open.unix() - now.unix()) as u64));
    }
    if now < Zone::NewYork.time(today, 16, 0) && now.unix() - newest.max(open.unix()) <= QUIET_AFTER_SECS { POLL } else { QUIET }
}

fn poll_wait(market: Market, newest: i64, now: KstTime) -> Duration {
    match market {
        Market::Futures if now.unix() - newest > QUIET_AFTER_SECS => QUIET,
        Market::Futures => POLL,
        Market::Spot => spot_wait(newest, now),
    }
}

async fn quote<Id: Copy>(client: &mut YahooClient, market: Market, target: Target<Id>, stored: Option<Quoted>, now: i64) -> Result<Quoted, FetchError> {
    let reading = client.fetch(market, target, now).await?;
    let day = market.trading_day(reading.as_of);
    let stored_base = stored.filter(|quoted| market.trading_day(quoted.as_of) == day).and_then(Quoted::known_base);
    let moved = rounded(reading.price - reading.previous, 4) != 0.0;
    let fresh = now - reading.as_of.0 <= QUIET_AFTER_SECS;
    let open_market_base = (moved && fresh).then_some(reading.previous);
    let replied_base = (moved || fresh).then_some(reading.previous);
    let base = match open_market_base.or(stored_base).or(replied_base) {
        Some(base) => base,
        None => client.fetch_previous_close(market, target, day).await?,
    };
    Ok(Quoted::against(reading, base))
}

struct Group<Id> {
    quotes: BTreeMap<Id, Quoted>,
    due: KstTime,
    backoff: Option<Duration>,
}

impl<Id: IndexId> Group<Id> {
    fn load(shared_dir: &Path) -> Group<Id> {
        let quotes = newest_file(shared_dir, Id::KIND, SNAPSHOT_EXTENSION)
            .and_then(|path| read_snapshot::<Id::Body>(&path, Id::KIND).ok())
            .map(|loaded| Id::unpack(loaded.body))
            .unwrap_or_default();
        Group { quotes, due: KstTime::from_unix(0), backoff: None }
    }

    fn newest(&self) -> i64 {
        self.quotes.values().map(|quoted| quoted.as_of.0).max().unwrap_or(0)
    }

    fn newest_in_session(&self) -> i64 {
        self.quotes.iter().filter(|(id, _)| !id.trades_off_session()).map(|(_, quoted)| quoted.as_of.0).max().unwrap_or(0)
    }

    fn write(&self, shared_dir: &Path, now: KstTime) -> io::Result<()> {
        let header = Header::new(Id::KIND, now.kst_date(), self.newest(), now.unix(), Vec::new());
        write_snapshot(shared_dir, header, Id::pack(&self.quotes)).map(drop)
    }

    async fn collect(&mut self, client: &mut YahooClient, shared_dir: &Path, clock: &Clock, started: KstTime) -> bool {
        let mut received = 0usize;
        let mut throttled = false;
        for &target in Id::TARGETS {
            let stored = self.quotes.get(&target.id).copied();
            match quote(client, Id::MARKET, target, stored, clock.now().unix()).await {
                Ok(quoted) => {
                    received += 1;
                    self.quotes.insert(target.id, quoted);
                }
                Err(error) if error.asks_to_back_off() => {
                    tracing::warn!(symbol = target.symbol, %error, "미국 지수 원천이 물러나라고 해 이번 회차를 멈춥니다");
                    throttled = true;
                    break;
                }
                Err(error) => tracing::warn!(symbol = target.symbol, %error, "미국 지수를 받지 못해 이전 값을 둡니다"),
            }
        }
        let mut written = received > 0;
        if written && let Err(error) = self.write(shared_dir, clock.now()) {
            tracing::error!(%error, "미국 지수 공용 자료를 쓰지 못했습니다");
            written = false;
        }
        if throttled {
            return true;
        }
        if written {
            self.backoff = None;
            self.due = later(started, poll_wait(Id::MARKET, self.newest_in_session(), started));
        } else {
            let wait = doubled(self.backoff);
            self.backoff = Some(wait);
            self.due = later(started, wait);
        }
        false
    }
}

#[derive(Clone, Copy)]
struct Hold {
    wait: Duration,
    until: KstTime,
}

pub struct UsIndexCollector {
    client: YahooClient,
    shared_dir: PathBuf,
    futures: Group<UsIndexFuturesId>,
    spots: Group<GlobalIndexId>,
    hold: Option<Hold>,
}

impl UsIndexCollector {
    pub fn new(client: YahooClient, shared_dir: PathBuf) -> UsIndexCollector {
        let futures = Group::load(&shared_dir);
        let spots = Group::load(&shared_dir);
        UsIndexCollector { client, shared_dir, futures, spots, hold: None }
    }

    pub async fn collect_due(&mut self, clock: &Clock) -> Duration {
        let started = clock.now();
        if self.hold.is_none_or(|hold| hold.until <= started) {
            let futures_due = self.futures.due <= started;
            let spots_due = self.spots.due <= started;
            let mut throttled = futures_due && self.futures.collect(&mut self.client, &self.shared_dir, clock, started).await;
            if !throttled && spots_due {
                throttled = self.spots.collect(&mut self.client, &self.shared_dir, clock, started).await;
            }
            if throttled {
                let wait = doubled(self.hold.map(|hold| hold.wait));
                self.hold = Some(Hold { wait, until: later(started, wait) });
            } else if futures_due || spots_due {
                self.hold = None;
            }
        }
        let due = self.futures.due.min(self.spots.due);
        let next = self.hold.map_or(due, |hold| due.max(hold.until));
        Duration::from_secs((next.unix() - clock.now().unix()).max(0) as u64)
    }
}

pub async fn run_loop(mut collector: UsIndexCollector, clock: Clock, mut stopped: watch::Receiver<bool>) {
    while !*stopped.borrow() {
        let wait = tokio::select! {
            wait = collector.collect_due(&clock) => wait,
            _ = stopped.wait_for(|stop| *stop) => break,
        };
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            _ = stopped.wait_for(|stop| *stop) => break,
        }
    }
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let Some((subcommand, rest)) = raw_arguments.split_first() else {
        eprintln!("us-futures: {USAGE}");
        return ExitCode::from(2);
    };
    if subcommand != "run" {
        eprintln!("us-futures: 알 수 없는 하위 명령입니다: {subcommand}. {USAGE}");
        return ExitCode::from(2);
    }
    let arguments = match Arguments::parse(rest, &RUN_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("us-futures run: {error}");
            return ExitCode::from(2);
        }
    };
    let shared_dir = arguments.value("shared").map(PathBuf::from).unwrap_or_else(|| arguments.data_dir().join("shared"));
    let base_url = match official_or_loopback("yahoo-base-url", arguments.value("yahoo-base-url"), DEFAULT_YAHOO_BASE_URL) {
        Ok(url) => url,
        Err(message) => {
            eprintln!("us-futures run: {message}");
            return ExitCode::from(2);
        }
    };
    init_logging();
    let client = match YahooClient::new(base_url, SPACING) {
        Ok(client) => client,
        Err(error) => {
            eprintln!("us-futures run: HTTP 클라이언트를 만들 수 없습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("us-futures run: 실행 환경을 만들지 못했습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(async move {
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(forward_termination_signals(stop));
        tracing::info!(shared_dir = %shared_dir.display(), "미국 지수 수신을 시작했습니다");
        run_loop(UsIndexCollector::new(client, shared_dir), Clock::system(), stopped).await;
        tracing::info!("미국 지수 수신을 끝냅니다");
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use axum::Router;
    use axum::extract::{Path as AxumPath, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use domain::KstDate;
    use market_time::kst;
    use serde_json::{Value, json};
    use shared_data::{Loaded, data_path};

    use super::*;

    const NOW: i64 = 1_797_817_348;
    const DEC_24_LAST_TRADE: i64 = 1_798_136_099;
    const DEC_26_IN_SEOUL: i64 = 1_798_258_800;
    const DEC_DAILY_BARS: [i64; 4] = [1_797_829_200, 1_797_915_600, 1_798_002_000, 1_798_122_600];
    const FUTURES_SYMBOLS: [&str; 4] = ["NQ=F", "ES=F", "YM=F", "RTY=F"];
    const SPOT_SYMBOLS: [&str; 6] = ["^IXIC", "^GSPC", "^DJI", "^SOX", "^RUT", "^VIX"];

    #[derive(Clone)]
    struct Call {
        symbol: String,
        agent: String,
        shape: String,
        arrived: Instant,
    }

    #[derive(Default)]
    struct FakeYahoo {
        replies: Mutex<HashMap<(String, String), (u16, Value)>>,
        calls: Mutex<Vec<Call>>,
    }

    impl FakeYahoo {
        fn put(&self, symbol: &str, range: &str, status: u16, body: Value) {
            self.replies.lock().unwrap().insert((symbol.to_owned(), range.to_owned()), (status, body));
        }

        fn meta(symbol: &str, exchange: &str) -> Value {
            let kind = if symbol.ends_with("=F") { "FUTURE" } else { "INDEX" };
            json!({"symbol": symbol, "exchangeName": exchange, "instrumentType": kind})
        }

        fn answer(&self, symbol: &str, exchange: &str, price: f64, previous: f64, time: i64) {
            let mut meta = Self::meta(symbol, exchange);
            meta["regularMarketPrice"] = json!(price);
            meta["chartPreviousClose"] = json!(previous);
            meta["regularMarketTime"] = json!(time);
            self.put(symbol, "1d", 200, json!({"chart": {"result": [{"meta": meta}], "error": null}}));
        }

        fn bars(&self, symbol: &str, exchange: &str, times: &[i64], closes: &[Option<f64>]) {
            let result = json!({"meta": Self::meta(symbol, exchange), "timestamp": times, "indicators": {"quote": [{"close": closes}]}});
            self.put(symbol, "5d", 200, json!({"chart": {"result": [result], "error": null}}));
        }

        fn fail(&self, symbol: &str, status: u16) {
            self.put(symbol, "1d", status, json!({"chart": {"result": null}}));
        }

        fn answer_all(&self, time: i64, bump: f64) {
            self.answer("NQ=F", "CME", 28122.0 + bump, 28118.25, time);
            self.answer("ES=F", "CME", 7370.25 + bump, 7372.0, time);
            self.answer("YM=F", "CBT", 49972.0 + bump, 50003.0, time);
            self.answer("RTY=F", "CME", 2705.2 + bump, 2707.4, time);
        }

        fn answer_spots(&self, time: i64) {
            self.answer("^IXIC", "NIM", 25187.15, 25028.96, time);
            self.answer("^GSPC", "SNP", 7430.93, 7378.44, time);
            self.answer("^DJI", "DJI", 50539.15, 50106.5, time);
            self.answer("^SOX", "NIM", 9743.25, 9831.27, time);
            self.answer("^RUT", "WCB", 2701.40, 2688.78, time);
            self.answer("^VIX", "CXI", 14.82, 15.68, time);
        }

        fn answer_closed_futures(&self) {
            for (symbol, exchange, price, closes) in [
                ("NQ=F", "CME", 28272.5, [28177.5, 27814.5, 28142.5, 28272.5]),
                ("ES=F", "CME", 7494.25, [7414.75, 7383.5, 7441.5, 7494.25]),
                ("YM=F", "CBT", 50880.0, [50207.0, 50174.0, 50484.0, 50880.0]),
                ("RTY=F", "CME", 2719.5, [2717.10009765625, 2696.800048828125, 2709.10009765625, 2719.5]),
            ] {
                self.answer(symbol, exchange, price, price, DEC_24_LAST_TRADE);
                self.bars(symbol, exchange, &DEC_DAILY_BARS, &closes.map(Some));
            }
        }

        fn calls(&self) -> Vec<Call> {
            self.calls.lock().unwrap().clone()
        }

        fn symbols_called(&self) -> Vec<String> {
            self.calls().into_iter().map(|call| call.symbol).collect()
        }

        fn count(&self, symbol: &str) -> usize {
            self.calls().iter().filter(|call| call.symbol == symbol).count()
        }

        fn forget(&self) {
            self.calls.lock().unwrap().clear();
        }
    }

    async fn chart(State(fake): State<Arc<FakeYahoo>>, AxumPath(symbol): AxumPath<String>, Query(query): Query<HashMap<String, String>>, headers: HeaderMap) -> Response {
        let agent = headers.get("user-agent").and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned();
        let range = query.get("range").cloned().unwrap_or_default();
        let shape = format!("{}/{range}", query.get("interval").cloned().unwrap_or_default());
        fake.calls.lock().unwrap().push(Call { symbol: symbol.clone(), agent, shape, arrived: Instant::now() });
        match fake.replies.lock().unwrap().get(&(symbol, range)).cloned() {
            Some((status, body)) => (StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        }
    }

    async fn spawn_fake() -> (Arc<FakeYahoo>, String) {
        let fake = Arc::new(FakeYahoo::default());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/v8/finance/chart/{symbol}", get(chart)).with_state(fake.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (fake, base)
    }

    fn collector(base: &str, dir: &Path) -> UsIndexCollector {
        UsIndexCollector::new(YahooClient::new(base.to_owned(), Duration::ZERO).unwrap(), dir.to_owned())
    }

    async fn harness() -> (Arc<FakeYahoo>, String, tempfile::TempDir, UsIndexCollector) {
        let (fake, base) = spawn_fake().await;
        let dir = tempfile::tempdir().unwrap();
        let collector = collector(&base, dir.path());
        (fake, base, dir, collector)
    }

    fn clock_at(unix: i64) -> Clock {
        Clock::frozen(KstTime::from_unix(unix))
    }

    fn december(day: u8, hour: u32, minute: u32) -> KstTime {
        kst(KstDate::new(2026, 12, day).unwrap(), hour, minute, 0)
    }

    fn jump_to(clock: &Clock, unix: i64) {
        clock.jump(unix - clock.now().unix());
    }

    async fn round_and_advance(collector: &mut UsIndexCollector, clock: &Clock) -> u64 {
        let wait = collector.collect_due(clock).await.as_secs();
        clock.jump(wait as i64);
        wait
    }

    fn written<Body: DeserializeOwned>(dir: &Path, kind: DataKind) -> Loaded<Body> {
        read_snapshot::<Body>(&newest_file(dir, kind, SNAPSHOT_EXTENSION).unwrap(), kind).unwrap()
    }

    fn futures_written(dir: &Path) -> Vec<(UsIndexFuturesId, f64, f64, f64)> {
        let loaded = written::<UsIndexFuturesBody>(dir, DataKind::UsIndexFutures);
        loaded.body.items.iter().map(|quote| (quote.id, quote.price, quote.change, quote.change_rate)).collect()
    }

    fn spots_written(dir: &Path) -> Vec<(GlobalIndexId, f64, f64, f64)> {
        let loaded = written::<GlobalIndicesBody>(dir, DataKind::UsSpotIndices);
        loaded.body.items.iter().map(|quote| (quote.id, quote.price, quote.change, quote.change_rate)).collect()
    }

    async fn spot_call_times(fake: &FakeYahoo, collector: &mut UsIndexCollector, clock: &Clock, until: KstTime, mut market: impl FnMut(i64)) -> Vec<i64> {
        let mut times = Vec::new();
        while clock.now() < until {
            let now = clock.now().unix();
            market(now);
            let before = fake.count("^GSPC");
            let wait = collector.collect_due(clock).await.as_secs();
            if fake.count("^GSPC") > before {
                times.push(now);
            }
            assert!(wait > 0);
            clock.jump(wait as i64);
        }
        times
    }

    fn unix_times(times: &[KstTime]) -> Vec<i64> {
        times.iter().map(|time| time.unix()).collect()
    }

    #[tokio::test]
    async fn one_round_writes_futures_and_spots_with_the_short_user_agent() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer_all(NOW - 610, 0.0);
        fake.answer_spots(NOW - 610);

        let wait = collector.collect_due(&clock_at(NOW)).await;

        assert_eq!(wait, POLL);
        assert_eq!(fake.symbols_called(), [&FUTURES_SYMBOLS[..], &SPOT_SYMBOLS[..]].concat());
        assert!(fake.calls().iter().all(|call| call.agent == "Mozilla/5.0" && call.shape == "1d/1d"));
        let loaded = written::<UsIndexFuturesBody>(dir.path(), DataKind::UsIndexFutures);
        assert_eq!(loaded.header.kind, DataKind::UsIndexFutures);
        assert_eq!(loaded.header.as_of, NOW - 610);
        assert_eq!(loaded.header.observation_date, KstTime::from_unix(NOW).kst_date().yyyymmdd());
        assert_eq!(
            loaded.body.items,
            vec![
                UsIndexFuturesQuote { id: UsIndexFuturesId::Nasdaq100, price: 28122.0, change: 3.75, change_rate: 0.0133, as_of: UnixSeconds(NOW - 610) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Sp500, price: 7370.25, change: -1.75, change_rate: -0.0237, as_of: UnixSeconds(NOW - 610) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Dow, price: 49972.0, change: -31.0, change_rate: -0.062, as_of: UnixSeconds(NOW - 610) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Russell2000, price: 2705.2, change: -2.2, change_rate: -0.0813, as_of: UnixSeconds(NOW - 610) },
            ]
        );
        assert_eq!(spots_written(dir.path()).len(), 6);
    }

    #[tokio::test]
    async fn a_rejected_symbol_keeps_its_previous_value_while_the_rest_update() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer_all(NOW - 610, 0.0);
        let clock = clock_at(NOW);
        collector.collect_due(&clock).await;

        fake.answer_all(NOW + 50, 10.0);
        fake.answer("NQ=F", "CME", 1.0, 28118.25, NOW + 50);
        fake.replies.lock().unwrap().get_mut(&("NQ=F".to_owned(), "1d".to_owned())).unwrap().1["chart"]["result"][0]["meta"]["symbol"] = json!("ES=F");
        fake.fail("YM=F", 404);
        jump_to(&clock, NOW + 60);

        assert_eq!(collector.collect_due(&clock).await, POLL);
        let prices: Vec<f64> = futures_written(dir.path()).into_iter().map(|(_, price, _, _)| price).collect();
        assert_eq!(prices, [28122.0, 7370.25 + 10.0, 49972.0, 2705.2 + 10.0]);
    }

    #[tokio::test]
    async fn nothing_received_writes_nothing_and_each_group_backs_off() {
        let (fake, _, dir, mut collector) = harness().await;
        let clock = clock_at(NOW);

        let mut waits = Vec::new();
        for _ in 0..5 {
            waits.push(round_and_advance(&mut collector, &clock).await);
        }

        assert_eq!(waits, [120, 240, 480, 900, 900]);
        assert_eq!(fake.count("NQ=F"), 5);
        assert!(newest_file(dir.path(), DataKind::UsIndexFutures, SNAPSHOT_EXTENSION).is_none());
        assert!(newest_file(dir.path(), DataKind::UsSpotIndices, SNAPSHOT_EXTENSION).is_none());
    }

    #[tokio::test]
    async fn quotes_that_stopped_moving_slow_the_polling_down() {
        let (fake, _, _dir, mut collector) = harness().await;
        fake.answer_all(NOW - QUIET_AFTER_SECS - 1, 0.0);
        fake.answer_spots(NOW - QUIET_AFTER_SECS - 1);

        assert_eq!(collector.collect_due(&clock_at(NOW)).await, QUIET);
    }

    #[tokio::test]
    async fn a_restarted_collector_keeps_the_values_it_wrote_before() {
        let (fake, base, dir, mut first) = harness().await;
        fake.answer_all(NOW - 610, 0.0);
        fake.answer_spots(NOW - 610);
        first.collect_due(&clock_at(NOW)).await;

        fake.answer_all(NOW + 50, 10.0);
        fake.fail("YM=F", 404);
        fake.fail("^DJI", 404);
        collector(&base, dir.path()).collect_due(&clock_at(NOW + 60)).await;

        assert_eq!(futures_written(dir.path())[2].1, 49972.0);
        assert_eq!(futures_written(dir.path()).len(), 4);
        assert_eq!(spots_written(dir.path()).len(), 6);
    }

    #[tokio::test]
    async fn a_closed_market_reply_keeps_the_change_against_the_stored_base() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer("NQ=F", "CME", 28272.5, 28142.5, DEC_24_LAST_TRADE);
        collector.collect_due(&clock_at(DEC_24_LAST_TRADE + 600)).await;

        fake.answer("NQ=F", "CME", 28272.5, 28272.5, DEC_24_LAST_TRADE);
        collector.collect_due(&clock_at(DEC_26_IN_SEOUL)).await;

        let quote = written::<UsIndexFuturesBody>(dir.path(), DataKind::UsIndexFutures).body.items[0].clone();
        assert_eq!((quote.price, quote.change, quote.change_rate), (28272.5, 130.0, 0.4619));
    }

    #[tokio::test]
    async fn right_after_a_contract_roll_the_stored_base_beats_the_daily_bar() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer("NQ=F", "CME", 28122.0, 28118.25, NOW - 610);
        collector.collect_due(&clock_at(NOW)).await;

        fake.answer("NQ=F", "CME", 28122.0, 28122.0, NOW - 610);
        fake.bars("NQ=F", "CME", &[NOW - 3 * 86_400], &[Some(27370.68)]);
        collector.collect_due(&clock_at(NOW + 3600)).await;

        assert_eq!(futures_written(dir.path()), [(UsIndexFuturesId::Nasdaq100, 28122.0, 3.75, 0.0133)]);
    }

    async fn nasdaq_after(replies: &[(i64, f64, f64, i64)]) -> (f64, f64) {
        let (fake, _, dir, mut collector) = harness().await;
        let clock = clock_at(replies[0].0);
        for &(now, price, previous, as_of) in replies {
            fake.answer("NQ=F", "CME", price, previous, as_of);
            jump_to(&clock, now);
            collector.collect_due(&clock).await;
        }
        let (_, _, change, rate) = futures_written(dir.path())[0];
        (change, rate)
    }

    #[tokio::test]
    async fn an_open_market_reply_corrects_the_base_first_seen_that_day_and_the_correction_survives_the_close() {
        let evening = (1_798_068_000, 28236.5, 28198.5, 1_798_067_400);
        let morning = (1_798_123_200, 28275.5, 28142.5, 1_798_122_600);
        let closed = (DEC_26_IN_SEOUL, 28272.5, 28272.5, DEC_24_LAST_TRADE);

        assert_eq!(nasdaq_after(&[evening]).await, (38.0, 0.1348));
        assert_eq!(nasdaq_after(&[evening, morning]).await, (133.0, 0.4726));
        assert_eq!(nasdaq_after(&[evening, morning, closed]).await, (130.0, 0.4619));
    }

    #[tokio::test]
    async fn a_contract_roll_within_a_trading_day_switches_to_the_new_contract_base() {
        let december_contract = (1_797_604_200, 27300.0, 27385.75, 1_797_603_600);
        let march_contract = (1_797_610_200, 27885.0, 27650.0, 1_797_609_600);
        let saturday = (1_797_699_600, 28118.25, 28118.25, 1_797_631_199);

        assert_eq!(nasdaq_after(&[december_contract, march_contract]).await, (235.0, 0.8499));
        assert_eq!(nasdaq_after(&[december_contract, march_contract, saturday]).await, (468.25, 1.6935));
    }

    const DEC_24_CHANGES: [(UsIndexFuturesId, f64, f64, f64); 4] = [
        (UsIndexFuturesId::Nasdaq100, 28272.5, 130.0, 0.4619),
        (UsIndexFuturesId::Sp500, 7494.25, 52.75, 0.7089),
        (UsIndexFuturesId::Dow, 50880.0, 396.0, 0.7844),
        (UsIndexFuturesId::Russell2000, 2719.5, 10.4, 0.3839),
    ];

    #[tokio::test]
    async fn closed_futures_without_a_stored_value_use_the_previous_daily_close() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer_closed_futures();

        collector.collect_due(&clock_at(DEC_26_IN_SEOUL)).await;

        assert_eq!(futures_written(dir.path()), DEC_24_CHANGES);
        assert!(fake.calls().iter().any(|call| call.symbol == "NQ=F" && call.shape == "1d/5d"));
    }

    #[tokio::test]
    async fn a_stored_file_frozen_at_zero_change_recovers_from_the_daily_close() {
        let (fake, base) = spawn_fake().await;
        let dir = tempfile::tempdir().unwrap();
        let frozen = DEC_24_CHANGES.map(|(id, price, _, _)| UsIndexFuturesQuote { id, price, change: 0.0, change_rate: 0.0, as_of: UnixSeconds(DEC_24_LAST_TRADE) });
        let day = KstTime::from_unix(DEC_26_IN_SEOUL).kst_date();
        write_snapshot(dir.path(), Header::new(DataKind::UsIndexFutures, day, DEC_24_LAST_TRADE, DEC_26_IN_SEOUL, Vec::new()), UsIndexFuturesBody { items: frozen.to_vec() }).unwrap();
        fake.answer_closed_futures();

        collector(&base, dir.path()).collect_due(&clock_at(DEC_26_IN_SEOUL)).await;

        assert_eq!(futures_written(dir.path()), DEC_24_CHANGES);
    }

    #[tokio::test]
    async fn a_korean_holiday_still_saves_all_six_spot_indices() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer_spots(1_798_137_666);
        fake.answer("^VIX", "CXI", 14.82, 14.82, 1_798_136_100);
        fake.bars(
            "^VIX",
            "CXI",
            &[1_797_840_000, 1_797_926_400, 1_798_012_800, 1_798_099_200, 1_798_185_600],
            &[Some(17.0), Some(17.350000381469727), Some(15.680000305175781), Some(14.819999694824219), None],
        );

        collector.collect_due(&clock_at(DEC_26_IN_SEOUL)).await;

        assert_eq!(
            spots_written(dir.path()),
            [
                (GlobalIndexId::Nasdaq, 25187.15, 158.19, 0.632),
                (GlobalIndexId::Sp500, 7430.93, 52.49, 0.7114),
                (GlobalIndexId::Dow, 50539.15, 432.65, 0.8635),
                (GlobalIndexId::Sox, 9743.25, -88.02, -0.8953),
                (GlobalIndexId::Russell2000, 2701.4, 12.62, 0.4694),
                (GlobalIndexId::Vix, 14.82, -0.86, -5.4847),
            ]
        );
    }

    #[tokio::test]
    async fn a_failed_daily_bar_keeps_the_previous_value_and_omits_what_never_arrived() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer("NQ=F", "CME", 28142.5, 27814.5, DEC_DAILY_BARS[2] + 3600);
        let clock = clock_at(DEC_DAILY_BARS[2] + 4200);
        collector.collect_due(&clock).await;
        let before = futures_written(dir.path());

        fake.answer("NQ=F", "CME", 28272.5, 28272.5, DEC_24_LAST_TRADE);
        fake.answer("ES=F", "CME", 7494.25, 7494.25, DEC_24_LAST_TRADE);
        fake.answer("YM=F", "CBT", 50880.0, 50880.0, DEC_24_LAST_TRADE);
        fake.bars("YM=F", "CBT", &DEC_DAILY_BARS, &[Some(50207.0), Some(50174.0), Some(50484.0), Some(50880.0)]);
        jump_to(&clock, DEC_26_IN_SEOUL);
        collector.collect_due(&clock).await;

        assert_eq!(futures_written(dir.path()), [before[0], DEC_24_CHANGES[2]]);
    }

    #[tokio::test]
    async fn spots_are_polled_every_minute_in_the_session_and_every_ten_minutes_when_closed() {
        let (fake, _, _dir, mut collector) = harness().await;
        let clock = Clock::frozen(december(22, 0, 0));
        let times = spot_call_times(&fake, &mut collector, &clock, december(22, 0, 3), |now| {
            fake.answer_all(now - 600, 0.0);
            fake.answer_spots(now);
        })
        .await;
        assert_eq!(times, unix_times(&[december(22, 0, 0), december(22, 0, 1), december(22, 0, 2)]));

        let closed = december(26, 13, 20);
        jump_to(&clock, closed.unix());
        assert_eq!(collector.collect_due(&clock).await, QUIET);
    }

    #[tokio::test]
    async fn closed_spots_stay_at_ten_minutes_while_futures_trade() {
        let (fake, _, _dir, mut collector) = harness().await;
        let clock = Clock::frozen(december(21, 17, 0));

        let times = spot_call_times(&fake, &mut collector, &clock, december(21, 17, 30), |now| {
            fake.answer_all(now - 600, 0.0);
            fake.answer_spots(december(19, 6, 0).unix());
        })
        .await;

        assert_eq!(times, unix_times(&[december(21, 17, 0), december(21, 17, 10), december(21, 17, 20)]));
        assert_eq!(fake.count("NQ=F"), 30);
    }

    #[tokio::test]
    async fn crossing_the_new_york_open_switches_spots_to_one_minute() {
        let march = |hour, minute| kst(KstDate::new(2027, 3, 15).unwrap(), hour, minute, 0);
        for (start, open, last_close) in [
            (december(21, 23, 3), december(21, 23, 30), december(19, 6, 0)),
            (march(22, 3), march(22, 30), kst(KstDate::new(2027, 3, 13).unwrap(), 6, 0, 0)),
        ] {
            let (fake, _, _dir, mut collector) = harness().await;
            let clock = Clock::frozen(start);

            let times = spot_call_times(&fake, &mut collector, &clock, open.plus_secs(180), |now| {
                fake.answer_all(now - 600, 0.0);
                fake.answer_spots(if now >= open.unix() { now } else { last_close.unix() });
            })
            .await;

            assert_eq!(times, unix_times(&[start, start.plus_secs(600), start.plus_secs(1200), open, open.plus_secs(60), open.plus_secs(120)]));
        }
    }

    #[tokio::test]
    async fn a_us_holiday_session_slows_down_half_an_hour_after_the_open() {
        let (fake, _, _dir, mut collector) = harness().await;
        let open = december(25, 23, 30);
        let clock = Clock::frozen(open);
        fake.answer_spots(DEC_24_LAST_TRADE);

        let times = spot_call_times(&fake, &mut collector, &clock, open.plus_secs(3100), |now| fake.answer_all(now - 600, 0.0)).await;

        let gaps: Vec<i64> = times.windows(2).map(|pair| pair[1] - pair[0]).collect();
        assert_eq!(gaps, [vec![60; 31], vec![600; 2]].concat());
    }

    #[tokio::test]
    async fn a_vix_that_trades_off_hours_does_not_keep_closed_spots_on_one_minute() {
        let (fake, _, _dir, mut collector) = harness().await;
        let open = december(25, 23, 30);
        let clock = Clock::frozen(open.plus_secs(3600));
        fake.answer_all(DEC_24_LAST_TRADE, 1.0);
        fake.answer_spots(DEC_24_LAST_TRADE);
        fake.answer("^VIX", "CXI", 14.82, 15.68, open.plus_secs(2700).unix());

        assert_eq!(collector.collect_due(&clock).await, QUIET);
    }

    #[tokio::test]
    async fn a_throttle_reply_holds_both_groups_and_doubles_up_to_the_limit() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer_all(NOW - 610, 0.0);
        fake.answer_spots(NOW - 610);
        let clock = clock_at(NOW);
        round_and_advance(&mut collector, &clock).await;

        fake.answer_all(NOW + 50, 10.0);
        fake.fail("ES=F", 429);
        fake.forget();
        assert_eq!(collector.collect_due(&clock).await.as_secs(), 120);
        assert_eq!(fake.symbols_called(), ["NQ=F", "ES=F"]);
        assert_eq!(futures_written(dir.path())[0].1, 28132.0);
        assert_eq!(futures_written(dir.path())[1].1, 7370.25);

        fake.forget();
        clock.jump(60);
        assert_eq!(collector.collect_due(&clock).await.as_secs(), 60);
        assert!(fake.calls().is_empty());
        clock.jump(60);

        let mut waits = Vec::new();
        for _ in 0..4 {
            waits.push(round_and_advance(&mut collector, &clock).await);
        }
        assert_eq!(waits, [240, 480, 900, 900]);

        fake.answer_all(NOW + 50, 10.0);
        assert_eq!(round_and_advance(&mut collector, &clock).await, 600);
        fake.fail("NQ=F", 503);
        assert_eq!(collector.collect_due(&clock).await.as_secs(), 120);
    }

    #[tokio::test]
    async fn a_throttled_spot_also_holds_the_futures() {
        let (fake, _, _dir, mut collector) = harness().await;
        fake.answer_all(NOW - 610, 0.0);
        fake.answer_spots(NOW - 610);
        fake.fail("^GSPC", 429);
        let clock = clock_at(NOW);

        assert_eq!(round_and_advance(&mut collector, &clock).await, 120);
        assert_eq!(fake.symbols_called(), [&FUTURES_SYMBOLS[..], &SPOT_SYMBOLS[..2]].concat());

        fake.forget();
        assert_eq!(round_and_advance(&mut collector, &clock).await, 240);
        assert_eq!(fake.count("NQ=F"), 1);
    }

    #[tokio::test]
    async fn a_throttled_daily_bar_holds_the_round_too() {
        let (fake, _, dir, mut collector) = harness().await;
        fake.answer_closed_futures();
        fake.put("ES=F", "5d", 429, json!({}));

        assert_eq!(collector.collect_due(&clock_at(DEC_26_IN_SEOUL)).await.as_secs(), 120);
        assert_eq!(fake.symbols_called(), ["NQ=F", "NQ=F", "ES=F", "ES=F"]);
        assert_eq!(futures_written(dir.path()), [DEC_24_CHANGES[0]]);
    }

    #[tokio::test]
    async fn every_call_waits_for_the_spacing_including_daily_bars_and_the_next_group() {
        let (fake, base) = spawn_fake().await;
        let dir = tempfile::tempdir().unwrap();
        let spacing = Duration::from_millis(30);
        let mut collector = UsIndexCollector::new(YahooClient::new(base, spacing).unwrap(), dir.path().to_owned());
        fake.answer_closed_futures();
        fake.answer_spots(DEC_24_LAST_TRADE);

        collector.collect_due(&clock_at(DEC_26_IN_SEOUL)).await;

        let calls = fake.calls();
        assert_eq!(calls.len(), 14);
        assert!(calls.windows(2).all(|pair| pair[1].arrived - pair[0].arrived >= spacing));
    }

    #[tokio::test]
    async fn the_loop_stops_when_asked() {
        let (fake, _, dir, collector) = harness().await;
        fake.answer_all(NOW - 610, 0.0);
        let (stop, stopped) = watch::channel(false);
        let task = tokio::spawn(run_loop(collector, clock_at(NOW), stopped));
        while fake.calls().len() < 10 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
        assert!(data_path(dir.path(), DataKind::UsIndexFutures, &KstTime::from_unix(NOW).kst_date().yyyymmdd(), SNAPSHOT_EXTENSION).exists());
    }

    #[tokio::test]
    async fn the_loop_stops_in_the_middle_of_a_round() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - 610, 0.0);
        let dir = tempfile::tempdir().unwrap();
        let collector = UsIndexCollector::new(YahooClient::new(base, Duration::from_secs(3600)).unwrap(), dir.path().to_owned());
        let (stop, stopped) = watch::channel(false);
        let task = tokio::spawn(run_loop(collector, clock_at(NOW), stopped));
        while fake.calls().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
        assert_eq!(fake.calls().len(), 1);
    }
}
