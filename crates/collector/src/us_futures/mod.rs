use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use browser_contract::market_overview::{UsIndexFuturesId, UsIndexFuturesQuote};
use market_time::Clock;
use shared_data::{DataKind, Header, SNAPSHOT_EXTENSION, UsIndexFuturesBody, newest_file, read_snapshot, write_snapshot};
use tokio::sync::watch;

use crate::args::{ArgSpec, Arguments};
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::financials::config::official_or_loopback;

pub mod yahoo;

use yahoo::{DEFAULT_YAHOO_BASE_URL, TARGETS, YahooClient};

const USAGE: &str = "사용법: collector us-futures run [--data <폴더>] [--shared <폴더>] [--yahoo-base-url <주소>]";
const RUN_SPEC: ArgSpec = ArgSpec { value_options: &["shared", "yahoo-base-url"], flag_options: &[] };
const QUIET_AFTER_SECS: i64 = 30 * 60;
const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Schedule {
    pub poll: Duration,
    pub quiet: Duration,
    pub spacing: Duration,
    pub first_backoff: Duration,
    pub max_backoff: Duration,
}

impl Default for Schedule {
    fn default() -> Schedule {
        Schedule {
            poll: Duration::from_secs(60),
            quiet: Duration::from_secs(10 * 60),
            spacing: Duration::from_secs(1),
            first_backoff: Duration::from_secs(2 * 60),
            max_backoff: Duration::from_secs(15 * 60),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Round {
    Fresh,
    Quiet,
    Failed,
}

pub fn next_wait(round: Round, backoff: Option<Duration>, schedule: &Schedule) -> (Duration, Option<Duration>) {
    match round {
        Round::Fresh => (schedule.poll, None),
        Round::Quiet => (schedule.quiet, None),
        Round::Failed => {
            let next = backoff.map_or(schedule.first_backoff, |previous| (previous * 2).min(schedule.max_backoff));
            (next, Some(next))
        }
    }
}

pub struct FuturesCollector {
    client: YahooClient,
    shared_dir: PathBuf,
    quotes: BTreeMap<UsIndexFuturesId, UsIndexFuturesQuote>,
}

impl FuturesCollector {
    pub fn new(client: YahooClient, shared_dir: PathBuf) -> FuturesCollector {
        let mut quotes = BTreeMap::new();
        if let Some(path) = newest_file(&shared_dir, DataKind::UsIndexFutures, SNAPSHOT_EXTENSION)
            && let Ok(loaded) = read_snapshot::<UsIndexFuturesBody>(&path, DataKind::UsIndexFutures)
        {
            for quote in loaded.body.items {
                quotes.insert(quote.id, quote);
            }
        }
        FuturesCollector { client, shared_dir, quotes }
    }

    pub async fn collect_once(&mut self, clock: &Clock, spacing: Duration) -> io::Result<Round> {
        let mut received = 0usize;
        let mut backed_off = false;
        for (index, target) in TARGETS.into_iter().enumerate() {
            if index > 0 && !spacing.is_zero() {
                tokio::time::sleep(spacing).await;
            }
            match self.client.fetch(target, clock.now().unix()).await {
                Ok(quote) => {
                    received += 1;
                    self.quotes.insert(quote.id, quote);
                }
                Err(error) if error.asks_to_back_off() => {
                    tracing::warn!(symbol = target.symbol, %error, "미국 지수선물 원천이 물러나라고 해 이번 회차를 멈춥니다");
                    backed_off = true;
                    break;
                }
                Err(error) => tracing::warn!(symbol = target.symbol, %error, "미국 지수선물을 받지 못해 이전 값을 둡니다"),
            }
        }
        let now = clock.now();
        if received > 0 {
            let items: Vec<UsIndexFuturesQuote> = self.quotes.values().cloned().collect();
            let as_of = items.iter().map(|quote| quote.as_of.0).max().unwrap_or(now.unix());
            write_snapshot(&self.shared_dir, Header::new(DataKind::UsIndexFutures, now.kst_date(), as_of, now.unix(), Vec::new()), UsIndexFuturesBody { items })?;
        }
        if backed_off || received == 0 {
            return Ok(Round::Failed);
        }
        let newest = self.quotes.values().map(|quote| quote.as_of.0).max().unwrap_or(0);
        Ok(if now.unix() - newest > QUIET_AFTER_SECS { Round::Quiet } else { Round::Fresh })
    }
}

pub async fn run_loop(mut collector: FuturesCollector, clock: Clock, schedule: Schedule, mut stopped: watch::Receiver<bool>) {
    let mut backoff = None;
    while !*stopped.borrow() {
        let round = match collector.collect_once(&clock, schedule.spacing).await {
            Ok(round) => round,
            Err(error) => {
                tracing::error!(%error, "미국 지수선물 공용 자료를 쓰지 못했습니다");
                Round::Failed
            }
        };
        let (wait, next_backoff) = next_wait(round, backoff, &schedule);
        backoff = next_backoff;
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
    let client = match YahooClient::new(base_url) {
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
        tracing::info!(shared_dir = %shared_dir.display(), "미국 지수선물 수신을 시작했습니다");
        run_loop(FuturesCollector::new(client, shared_dir), Clock::system(), Schedule::default(), stopped).await;
        tracing::info!("미국 지수선물 수신을 끝냅니다");
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::extract::{Path as AxumPath, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use browser_contract::UnixSeconds;
    use domain::KstTime;
    use serde_json::json;
    use shared_data::{Loaded, data_path};

    use super::*;

    const NOW: i64 = 1_797_817_348;

    #[derive(Default)]
    struct FakeYahoo {
        replies: Mutex<HashMap<String, (u16, serde_json::Value)>>,
        calls: Mutex<Vec<(String, String, String)>>,
    }

    impl FakeYahoo {
        fn answer(&self, symbol: &str, exchange: &str, price: f64, previous: f64, time: i64) {
            let body = json!({"chart": {"result": [{"meta": {
                "symbol": symbol, "exchangeName": exchange, "instrumentType": "FUTURE",
                "regularMarketPrice": price, "chartPreviousClose": previous, "regularMarketTime": time
            }}], "error": null}});
            self.replies.lock().unwrap().insert(symbol.to_owned(), (200, body));
        }

        fn fail(&self, symbol: &str, status: u16) {
            self.replies.lock().unwrap().insert(symbol.to_owned(), (status, json!({"chart": {"result": null}})));
        }

        fn answer_all(&self, time: i64, bump: f64) {
            self.answer("NQ=F", "CME", 28122.0 + bump, 28118.25, time);
            self.answer("ES=F", "CME", 7370.25 + bump, 7372.0, time);
            self.answer("YM=F", "CBT", 49972.0 + bump, 50003.0, time);
            self.answer("RTY=F", "CME", 2705.2 + bump, 2707.4, time);
        }

        fn symbols_called(&self) -> Vec<String> {
            self.calls.lock().unwrap().iter().map(|(symbol, _, _)| symbol.clone()).collect()
        }
    }

    async fn chart(State(fake): State<Arc<FakeYahoo>>, AxumPath(symbol): AxumPath<String>, Query(query): Query<HashMap<String, String>>, headers: HeaderMap) -> Response {
        let agent = headers.get("user-agent").and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned();
        let shape = format!("{}/{}", query.get("interval").cloned().unwrap_or_default(), query.get("range").cloned().unwrap_or_default());
        fake.calls.lock().unwrap().push((symbol.clone(), agent, shape));
        match fake.replies.lock().unwrap().get(&symbol).cloned() {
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

    fn clock_at(unix: i64) -> Clock {
        Clock::frozen(KstTime::from_unix(unix))
    }

    fn written(dir: &std::path::Path) -> Loaded<UsIndexFuturesBody> {
        read_snapshot::<UsIndexFuturesBody>(&newest_file(dir, DataKind::UsIndexFutures, SNAPSHOT_EXTENSION).unwrap(), DataKind::UsIndexFutures).unwrap()
    }

    fn prices(dir: &std::path::Path) -> Vec<(UsIndexFuturesId, f64)> {
        written(dir).body.items.iter().map(|quote| (quote.id, quote.price)).collect()
    }

    #[tokio::test]
    async fn one_round_writes_all_four_futures_with_the_short_user_agent() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - 610, 0.0);
        let dir = tempfile::tempdir().unwrap();
        let mut collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());

        let round = collector.collect_once(&clock_at(NOW), Duration::ZERO).await.unwrap();

        assert_eq!(round, Round::Fresh);
        let calls = fake.calls.lock().unwrap().clone();
        assert_eq!(calls.iter().map(|(symbol, _, _)| symbol.as_str()).collect::<Vec<_>>(), ["NQ=F", "ES=F", "YM=F", "RTY=F"]);
        assert!(calls.iter().all(|(_, agent, shape)| agent == "Mozilla/5.0" && shape == "1d/1d"));
        let loaded = written(dir.path());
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
    }

    #[tokio::test]
    async fn a_rejected_symbol_keeps_its_previous_value_while_the_rest_update() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - 610, 0.0);
        let dir = tempfile::tempdir().unwrap();
        let mut collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());
        collector.collect_once(&clock_at(NOW), Duration::ZERO).await.unwrap();

        fake.answer_all(NOW + 50, 10.0);
        fake.answer("NQ=F", "CME", 1.0, 28118.25, NOW + 50);
        fake.replies.lock().unwrap().get_mut("NQ=F").unwrap().1["chart"]["result"][0]["meta"]["symbol"] = json!("ES=F");
        fake.fail("YM=F", 404);
        let round = collector.collect_once(&clock_at(NOW + 60), Duration::ZERO).await.unwrap();

        assert_eq!(round, Round::Fresh);
        assert_eq!(
            prices(dir.path()),
            vec![(UsIndexFuturesId::Nasdaq100, 28122.0), (UsIndexFuturesId::Sp500, 7370.25 + 10.0), (UsIndexFuturesId::Dow, 49972.0), (UsIndexFuturesId::Russell2000, 2705.2 + 10.0)]
        );
    }

    #[tokio::test]
    async fn a_throttle_reply_stops_the_round_and_asks_for_back_off() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - 610, 0.0);
        let dir = tempfile::tempdir().unwrap();
        let mut collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());
        collector.collect_once(&clock_at(NOW), Duration::ZERO).await.unwrap();
        fake.calls.lock().unwrap().clear();

        fake.answer_all(NOW + 50, 10.0);
        fake.fail("ES=F", 429);
        let round = collector.collect_once(&clock_at(NOW + 60), Duration::ZERO).await.unwrap();

        assert_eq!(round, Round::Failed);
        assert_eq!(fake.symbols_called(), ["NQ=F", "ES=F"]);
        assert_eq!(prices(dir.path())[0], (UsIndexFuturesId::Nasdaq100, 28132.0));
        assert_eq!(prices(dir.path())[1], (UsIndexFuturesId::Sp500, 7370.25));
    }

    #[tokio::test]
    async fn nothing_received_writes_nothing_and_fails_the_round() {
        let (fake, base) = spawn_fake().await;
        for symbol in ["NQ=F", "ES=F", "YM=F", "RTY=F"] {
            fake.fail(symbol, 404);
        }
        let dir = tempfile::tempdir().unwrap();
        let mut collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());

        assert_eq!(collector.collect_once(&clock_at(NOW), Duration::ZERO).await.unwrap(), Round::Failed);
        assert!(newest_file(dir.path(), DataKind::UsIndexFutures, SNAPSHOT_EXTENSION).is_none());
    }

    #[tokio::test]
    async fn quotes_that_stopped_moving_slow_the_polling_down() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - QUIET_AFTER_SECS - 1, 0.0);
        let dir = tempfile::tempdir().unwrap();
        let mut collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());

        assert_eq!(collector.collect_once(&clock_at(NOW), Duration::ZERO).await.unwrap(), Round::Quiet);
    }

    #[tokio::test]
    async fn a_restarted_collector_keeps_the_values_it_wrote_before() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - 610, 0.0);
        let dir = tempfile::tempdir().unwrap();
        FuturesCollector::new(YahooClient::new(base.clone()).unwrap(), dir.path().to_owned()).collect_once(&clock_at(NOW), Duration::ZERO).await.unwrap();

        fake.answer_all(NOW + 50, 10.0);
        fake.fail("YM=F", 404);
        let mut restarted = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());
        restarted.collect_once(&clock_at(NOW + 60), Duration::ZERO).await.unwrap();

        assert_eq!(prices(dir.path())[2], (UsIndexFuturesId::Dow, 49972.0));
        assert_eq!(written(dir.path()).body.items.len(), 4);
    }

    const DEC_24_LAST_TRADE: i64 = 1_798_136_099;
    const DEC_26_IN_SEOUL: i64 = 1_798_258_800;

    #[tokio::test]
    async fn a_closed_market_reply_keeps_the_change_against_the_stored_base() {
        let (fake, base) = spawn_fake().await;
        let dir = tempfile::tempdir().unwrap();
        let mut collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());
        fake.answer("NQ=F", "CME", 28272.5, 28142.5, DEC_24_LAST_TRADE);
        collector.collect_once(&clock_at(DEC_24_LAST_TRADE + 600), Duration::ZERO).await.unwrap();

        fake.answer("NQ=F", "CME", 28272.5, 28272.5, DEC_24_LAST_TRADE);
        collector.collect_once(&clock_at(DEC_26_IN_SEOUL), Duration::ZERO).await.unwrap();

        let quote = written(dir.path()).body.items[0].clone();
        assert_eq!((quote.price, quote.change, quote.change_rate), (28272.5, 130.0, 0.4619));
    }

    #[tokio::test]
    async fn the_loop_stops_when_asked() {
        let (fake, base) = spawn_fake().await;
        fake.answer_all(NOW - 610, 0.0);
        let dir = tempfile::tempdir().unwrap();
        let collector = FuturesCollector::new(YahooClient::new(base).unwrap(), dir.path().to_owned());
        let (stop, stopped) = watch::channel(false);
        let schedule = Schedule { spacing: Duration::ZERO, ..Schedule::default() };
        let task = tokio::spawn(run_loop(collector, clock_at(NOW), schedule, stopped));
        while fake.calls.lock().unwrap().len() < 4 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
        assert!(data_path(dir.path(), DataKind::UsIndexFutures, &KstTime::from_unix(NOW).kst_date().yyyymmdd(), SNAPSHOT_EXTENSION).exists());
    }

    #[test]
    fn failed_rounds_back_off_doubling_up_to_the_limit_and_a_good_round_resets() {
        let schedule = Schedule::default();
        let (first, backoff) = next_wait(Round::Failed, None, &schedule);
        assert_eq!(first, Duration::from_secs(120));
        let (second, backoff) = next_wait(Round::Failed, backoff, &schedule);
        assert_eq!(second, Duration::from_secs(240));
        let (third, backoff) = next_wait(Round::Failed, backoff, &schedule);
        let (fourth, backoff) = next_wait(Round::Failed, backoff, &schedule);
        assert_eq!((third, fourth), (Duration::from_secs(480), Duration::from_secs(900)));
        assert_eq!(next_wait(Round::Failed, backoff, &schedule).0, Duration::from_secs(900));
        assert_eq!(next_wait(Round::Fresh, backoff, &schedule), (Duration::from_secs(60), None));
        assert_eq!(next_wait(Round::Quiet, backoff, &schedule), (Duration::from_secs(600), None));
    }
}
