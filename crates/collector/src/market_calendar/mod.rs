use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use browser_contract::market_overview::MarketCalendarEvent;
use domain::{KstDate, KstTime};
use market_time::Clock;
use server::config::Secret;
use server::financials::client::Client;
use shared_data::{DataKind, Header, MarketCalendarBody, MarketCalendarFeed, MarketCalendarFeedId, SNAPSHOT_EXTENSION, newest_file, read_snapshot, write_snapshot};
use tokio::sync::watch;

use crate::args::{ArgSpec, Arguments};
use crate::calendar::{CachedHolidaysOnly, Calendar};
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::financials::config::{OFFICIAL_DART_URL, OFFICIAL_KIND_URL, read_key};

mod earnings_korea;
mod earnings_us;
#[cfg(test)]
mod earnings_tests;
mod filings;
mod html;
mod offerings;
mod pages;
mod rules;
mod yearly;
pub(crate) mod zone;

use earnings_korea::KoreanEarnings;
use earnings_us::UsEarnings;
use pages::{Page, PageClient, official_pages};
use rules::{KoreanMarket, rule_events};
use yearly::{us_market_closures, yearly_events};

const USAGE: &str = "사용법: collector market-calendar <run|once> [--data <폴더>] [--shared <폴더>] [--dart-key <키 파일>]";
const RUN_SPEC: ArgSpec = ArgSpec { value_options: &["shared", "dart-key"], flag_options: &[] };
const DAYS_BEFORE: i64 = 7;
const DAYS_AHEAD: i64 = 60;
const REFRESH_EVERY: Duration = Duration::from_secs(3 * 60 * 60);
const RETRY_AFTER: Duration = Duration::from_secs(30 * 60);
const US_EARNINGS_EVERY_SECS: i64 = 24 * 60 * 60;
const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Round {
    Complete,
    SomeFailed,
}

pub struct MarketCalendar {
    data_dir: PathBuf,
    shared_dir: PathBuf,
    page_client: PageClient,
    pages: Vec<Page>,
    dart: Option<Client>,
    us_earnings: Option<UsEarnings>,
    korean_earnings: KoreanEarnings,
    us_earnings_asked_at: Option<i64>,
    feeds: BTreeMap<MarketCalendarFeedId, MarketCalendarFeed>,
}

impl MarketCalendar {
    pub fn new(data_dir: PathBuf, shared_dir: PathBuf, page_client: PageClient, pages: Vec<Page>, dart: Option<Client>, us_earnings: Option<UsEarnings>) -> MarketCalendar {
        let body = newest_file(&shared_dir, DataKind::MarketCalendar, SNAPSHOT_EXTENSION)
            .and_then(|path| read_snapshot::<MarketCalendarBody>(&path, DataKind::MarketCalendar).ok())
            .map(|loaded| loaded.body)
            .unwrap_or_default();
        let us_earnings_asked_at = body.us_earnings_asked_at;
        let feeds = body.feeds.into_iter().map(|feed| (feed.id, feed)).collect();
        MarketCalendar { data_dir, shared_dir, page_client, pages, dart, us_earnings, korean_earnings: KoreanEarnings::default(), us_earnings_asked_at, feeds }
    }

    fn keep(&mut self, id: MarketCalendarFeedId, now: KstTime, mut events: Vec<MarketCalendarEvent>) {
        let shown = now.kst_date().add_days(-DAYS_BEFORE)..=now.kst_date().add_days(DAYS_AHEAD);
        events.retain(|event| shown.contains(&event.day.0));
        self.feeds.insert(id, MarketCalendarFeed { id, received_at: now.unix(), events });
    }

    pub async fn refresh(&mut self, now: KstTime) -> io::Result<Round> {
        let today = now.kst_date();
        let yearly = yearly_events();
        warn_when_yearly_table_runs_out(&yearly, today);
        let korea = KoreanMarket::new(Calendar::load(&self.data_dir, &CachedHolidaysOnly, &Secret::new(String::new()), now.unix() * 1000).await);
        let rules = rule_events(today.add_days(-DAYS_BEFORE), today.add_days(DAYS_AHEAD), &korea, &us_market_closures(&yearly));
        self.keep(MarketCalendarFeedId::YearlyTable, now, yearly);
        self.keep(MarketCalendarFeedId::Rules, now, rules);

        let mut round = Round::Complete;
        for page in self.pages.clone() {
            match self.page_client.fetch(&page).await {
                Ok(events) => self.keep(page.feed, now, events),
                Err(error) => {
                    tracing::warn!(feed = ?page.feed, %error, "일정 원천을 받지 못해 이전 일정을 둡니다");
                    round = Round::SomeFailed;
                }
            }
        }
        if let Some(dart) = &self.dart {
            let offerings = offerings::offering_events(dart, today).await;
            let previous = self.feeds.get(&MarketCalendarFeedId::EarningsKorea).map_or(&[][..], |feed| feed.events.as_slice());
            let earnings = self.korean_earnings.events(dart, &self.shared_dir, today, previous).await;
            match offerings {
                Ok(events) => self.keep(MarketCalendarFeedId::Offerings, now, events),
                Err(error) => {
                    tracing::warn!(?error, "공모·상장 일정을 받지 못해 이전 일정을 둡니다");
                    round = Round::SomeFailed;
                }
            }
            match earnings {
                Ok(events) => self.keep(MarketCalendarFeedId::EarningsKorea, now, events),
                Err(error) => {
                    tracing::warn!(?error, "국내 실적 일정을 받지 못해 이전 일정을 둡니다");
                    round = Round::SomeFailed;
                }
            }
        }
        if let Some(yahoo) = &self.us_earnings
            && self.us_earnings_asked_at.is_none_or(|asked| now.unix() - asked >= US_EARNINGS_EVERY_SECS)
        {
            self.us_earnings_asked_at = Some(now.unix());
            match yahoo.events(now).await {
                Ok(events) => self.keep(MarketCalendarFeedId::EarningsUs, now, events),
                Err(error) => {
                    tracing::warn!(%error, "미국 실적 일정을 받지 못해 이전 일정을 둡니다");
                    round = Round::SomeFailed;
                }
            }
        }
        let body = MarketCalendarBody { feeds: self.feeds.values().cloned().collect(), us_earnings_asked_at: self.us_earnings_asked_at };
        write_snapshot(&self.shared_dir, Header::new(DataKind::MarketCalendar, today, now.unix(), now.unix(), Vec::new()), body)?;
        Ok(round)
    }
}

fn warn_when_yearly_table_runs_out(yearly: &[MarketCalendarEvent], today: KstDate) {
    if yearly.iter().map(|event| event.day.0).max().is_none_or(|last| last < today.add_days(DAYS_AHEAD)) {
        tracing::warn!("연간 일정표(yearly.tsv)에 다음 해 일정을 더해야 합니다");
    }
}

async fn run_loop(mut calendar: MarketCalendar, clock: Clock, mut stopped: watch::Receiver<bool>) {
    while !*stopped.borrow() {
        let wait = match calendar.refresh(clock.now()).await {
            Ok(Round::Complete) => REFRESH_EVERY,
            Ok(Round::SomeFailed) => RETRY_AFTER,
            Err(error) => {
                tracing::error!(%error, "시장 일정 공용 자료를 쓰지 못했습니다");
                RETRY_AFTER
            }
        };
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            _ = stopped.wait_for(|stop| *stop) => break,
        }
    }
}

fn dart_client(key_path: Option<&str>) -> Option<Client> {
    let key = match read_key(Path::new(key_path?)) {
        Ok(key) => key,
        Err(error) => {
            tracing::warn!(%error, "DART 키를 읽지 못해 공모·상장·국내 실적 일정을 뺍니다");
            return None;
        }
    };
    Client::new(key, OFFICIAL_DART_URL.to_owned(), OFFICIAL_KIND_URL.to_owned())
        .inspect_err(|error| tracing::warn!(?error, "DART 연결을 만들지 못해 공모·상장·국내 실적 일정을 뺍니다"))
        .ok()
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let Some((subcommand, rest)) = raw_arguments.split_first().filter(|(subcommand, _)| matches!(subcommand.as_str(), "run" | "once")) else {
        eprintln!("market-calendar: {USAGE}");
        return ExitCode::from(2);
    };
    let arguments = match Arguments::parse(rest, &RUN_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("market-calendar {subcommand}: {error}");
            return ExitCode::from(2);
        }
    };
    init_logging();
    let page_client = match PageClient::new() {
        Ok(client) => client,
        Err(error) => {
            eprintln!("market-calendar {subcommand}: HTTP 클라이언트를 만들 수 없습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("market-calendar {subcommand}: 실행 환경을 만들지 못했습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    let data_dir = arguments.data_dir();
    let shared_dir = arguments.value("shared").map(PathBuf::from).unwrap_or_else(|| data_dir.join("shared"));
    let us_earnings = UsEarnings::official().inspect_err(|error| tracing::warn!(%error, "야후 연결을 만들지 못해 미국 실적 일정을 뺍니다")).ok();
    let mut calendar = MarketCalendar::new(data_dir, shared_dir, page_client, official_pages(), dart_client(arguments.value("dart-key")), us_earnings);
    let clock = Clock::system();
    let once = subcommand == "once";
    let code = runtime.block_on(async move {
        if once {
            return match calendar.refresh(clock.now()).await {
                Ok(Round::Complete) => ExitCode::SUCCESS,
                Ok(Round::SomeFailed) => ExitCode::FAILURE,
                Err(error) => {
                    eprintln!("market-calendar once: 공용 자료를 쓰지 못했습니다: {error}");
                    ExitCode::FAILURE
                }
            };
        }
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(forward_termination_signals(stop));
        tracing::info!("시장 일정 수신을 시작했습니다");
        run_loop(calendar, clock, stopped).await;
        tracing::info!("시장 일정 수신을 끝냅니다");
        ExitCode::SUCCESS
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    code
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::extract::State;
    use axum::http::StatusCode;
    use axum::routing::get;
    use market_time::kst;

    use super::*;

    const ECB_PAGE: &str = "<dl><dt>04/02/2027</dt><dd>Governing Council of the ECB: monetary policy meeting in Frankfurt (Day 2), followed by press conference</dd></dl>";

    type Reply = Arc<Mutex<(StatusCode, &'static str)>>;

    async fn spawn_page(reply: Reply) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().route("/", get(|State(reply): State<Reply>| async move { *reply.lock().unwrap() })).with_state(reply);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/")
    }

    fn written_names(dir: &Path) -> Vec<String> {
        let path = newest_file(dir, DataKind::MarketCalendar, SNAPSHOT_EXTENSION).unwrap();
        read_snapshot::<MarketCalendarBody>(&path, DataKind::MarketCalendar).unwrap().body.events().into_iter().map(|event| event.name).collect()
    }

    #[tokio::test]
    async fn a_failed_page_keeps_its_last_events_even_after_a_restart() {
        let reply: Reply = Arc::new(Mutex::new((StatusCode::OK, ECB_PAGE)));
        let url = spawn_page(reply.clone()).await;
        let dir = tempfile::tempdir().unwrap();
        let start = || {
            let pages = vec![Page { feed: MarketCalendarFeedId::Ecb, url: url.clone(), parse: pages::parse_ecb }];
            MarketCalendar::new(dir.path().to_owned(), dir.path().join("shared"), PageClient::new().unwrap(), pages, None, None)
        };
        let shared = dir.path().join("shared");
        let now = kst(KstDate::new(2027, 1, 13).unwrap(), 9, 0, 0);

        assert_eq!(start().refresh(now).await.unwrap(), Round::Complete);
        let names = written_names(&shared);
        assert!(["ECB 기준금리", "금통위 기준금리", "옵션 만기", "12월 소비자물가"].iter().all(|name| names.iter().any(|written| written == name)));

        for broken in [(StatusCode::BAD_GATEWAY, ""), (StatusCode::OK, "<html>점검 중</html>")] {
            *reply.lock().unwrap() = broken;
            assert_eq!(start().refresh(now.plus_secs(3600)).await.unwrap(), Round::SomeFailed);
            assert_eq!(written_names(&shared), names);
        }
    }
}
