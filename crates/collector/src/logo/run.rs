use std::process::ExitCode;
use std::time::Duration;

use market_time::Clock;
use server::symbol_logos::{COLLECT_AT, LogoClient, LogoFolder, LogoSchedule, run_loop};
use tokio::sync::watch;

use super::config::{RUN_SPEC, RunConfig};
use crate::args::Arguments;
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::etf::symbols::{POLL_INTERVAL, watch_symbols};

const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);

fn usage_error(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("logo run: {message}");
    ExitCode::from(2)
}

fn failure(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("logo run: {message}");
    ExitCode::FAILURE
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &RUN_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => return usage_error(error),
    };
    let config = match RunConfig::load(&arguments) {
        Ok(config) => config,
        Err(message) => return usage_error(message),
    };
    init_logging();
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return failure(format_args!("실행 환경을 만들지 못했습니다: {error}")),
    };
    let code = runtime.block_on(async move {
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(forward_termination_signals(stop));
        execute_with_shutdown(config, Clock::system(), POLL_INTERVAL, stopped).await
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    code
}

pub async fn execute_with_shutdown(config: RunConfig, clock: Clock, symbol_poll: Duration, stopped: watch::Receiver<bool>) -> ExitCode {
    let RunConfig { shared_dir, logo_base_url, spacing } = config;
    let client = match LogoClient::new(logo_base_url) {
        Ok(client) => client,
        Err(error) => return failure(format_args!("종목 로고 HTTP 클라이언트를 만들 수 없습니다: {error}")),
    };
    let folder = LogoFolder::in_shared(&shared_dir);
    let (symbols, symbols_task) = watch_symbols(shared_dir, symbol_poll, stopped.clone());
    tracing::info!(folder = %folder.root().display(), "종목 로고 프로세스를 시작했습니다");
    run_loop(clock, symbols, folder, client, LogoSchedule { collect_at: COLLECT_AT, spacing }, stopped).await;
    symbols_task.abort();
    tracing::info!("종목 로고 프로세스를 끝냅니다");
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::extract::{Path as AxumPath, State};
    use axum::http::StatusCode;
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use domain::{KstDate, KstTime, ListingRow, StockCode};
    use market_time::{kst, next_daily};
    use server::symbol_logos::{DayOutcome, StopReason, collect_day};
    use shared_data::{DataKind, Header, ListedRow, SymbolsBody, write_snapshot};

    use super::*;

    const LOGO: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#123456"/></svg>"##;
    const SCRIPTED: &str = r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#;

    #[derive(Default)]
    struct FakeLogos {
        calls: watch::Sender<Vec<String>>,
        replies: Mutex<HashMap<String, (u16, String)>>,
    }

    impl FakeLogos {
        fn set(&self, code: &str, status: u16, body: &str) {
            self.replies.lock().unwrap().insert(format!("Stock{code}.svg"), (status, body.into()));
        }

        fn take_calls(&self) -> Vec<String> {
            self.calls.send_replace(Vec::new())
        }
    }

    async fn logo(State(fake): State<Arc<FakeLogos>>, AxumPath(file): AxumPath<String>) -> Response {
        fake.calls.send_modify(|calls| calls.push(file.clone()));
        match fake.replies.lock().unwrap().get(&file).cloned() {
            Some((status, body)) => (StatusCode::from_u16(status).unwrap(), body).into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        }
    }

    async fn spawn_fake() -> (Arc<FakeLogos>, String) {
        let fake = Arc::new(FakeLogos::default());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/imgstock/fn/real/logo/stock/{file}", get(logo)).with_state(fake.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (fake, base)
    }

    fn listed(rows: &[(&str, &str, &str)]) -> SymbolsBody {
        let rows = rows.iter().map(|(code, market_code, class)| {
            ListedRow::from(&ListingRow {
                code: (*code).into(),
                name: format!("가상{code}"),
                market_code: (*market_code).into(),
                company_class_name: (*class).into(),
                nxt_enable: "N".into(),
                reg_day: "20200101".into(),
                audit_info: "정상".into(),
                state: String::new(),
                list_count: "1000000".into(),
            })
        });
        SymbolsBody { rows: rows.collect() }
    }

    fn common(codes: &[&str]) -> SymbolsBody {
        listed(&codes.iter().map(|code| (*code, "0", "")).collect::<Vec<_>>())
    }

    fn write_symbols(shared: &Path, body: &SymbolsBody) {
        let header = Header { format_version: 1, kind: DataKind::Symbols, observation_date: "20261120".into(), as_of: 1_795_100_000, written_at: 1_795_100_000, sources: vec![] };
        write_snapshot(shared, header, body).unwrap();
    }

    fn day(day: u8) -> KstDate {
        KstDate::new(2026, 11, day).unwrap()
    }

    fn shown(folder: &LogoFolder, codes: &[&str]) -> Vec<String> {
        let codes: Vec<StockCode> = codes.iter().map(|code| StockCode::parse(code).unwrap()).collect();
        folder.read_shown(&codes).into_iter().map(|(code, _)| code.as_str().to_owned()).collect()
    }

    async fn collect(folder: &LogoFolder, base: &str, body: &SymbolsBody, today: KstDate) -> DayOutcome {
        let client = LogoClient::new(base.to_owned()).unwrap();
        let directory = server::symbols::directory_of_body(body);
        let (_running, mut stop) = watch::channel(false);
        collect_day(folder, &client, &directory, today, Duration::ZERO, &mut stop).await
    }

    async fn run_until_calls(base: &str, shared: &Path, now: KstTime, fake: &FakeLogos, expected: usize) -> Vec<String> {
        let config = RunConfig { shared_dir: shared.to_owned(), logo_base_url: base.to_owned(), spacing: Duration::ZERO };
        let (stop, stopped) = watch::channel(false);
        let clock = Clock::frozen(now);
        let task = tokio::spawn(execute_with_shutdown(config, clock.clone(), Duration::from_millis(5), stopped));
        if expected == 0 {
            let waiting = clock.until_someone_sleeps_until(next_daily(now, COLLECT_AT));
            tokio::time::timeout(Duration::from_secs(30), waiting).await.expect("다음 시각까지 자지 않았다");
        } else {
            let mut calls = fake.calls.subscribe();
            let asked = calls.wait_for(|calls| calls.len() >= expected);
            tokio::time::timeout(Duration::from_secs(30), asked).await.expect("로고 요청이 다 오지 않았다").unwrap();
        }
        stop.send(true).unwrap();
        assert_eq!(task.await.unwrap(), ExitCode::SUCCESS);
        fake.take_calls()
    }

    #[tokio::test]
    async fn the_process_collects_only_company_shares_once_the_morning_time_has_passed() {
        let (fake, base) = spawn_fake().await;
        let shared = tempfile::tempdir().unwrap();
        write_symbols(shared.path(), &listed(&[("005930", "0", ""), ("005935", "0", ""), ("091160", "8", "ETF"), ("500001", "60", "")]));
        fake.set("005930", 200, LOGO);
        assert!(run_until_calls(&base, shared.path(), kst(day(20), 5, 29, 0), &fake, 0).await.is_empty());
        assert_eq!(run_until_calls(&base, shared.path(), kst(day(20), 5, 30, 0), &fake, 2).await, ["Stock005930.svg", "Stock005935.svg"]);
    }

    #[tokio::test]
    async fn a_symbol_is_asked_once_a_month_and_a_failure_again_the_next_day() {
        let (fake, base) = spawn_fake().await;
        let shared = tempfile::tempdir().unwrap();
        let folder = LogoFolder::in_shared(shared.path());
        let body = common(&["000660", "005930", "035420"]);
        fake.set("005930", 200, LOGO);
        fake.set("035420", 500, "");
        assert_eq!(collect(&folder, &base, &body, day(2)).await, DayOutcome { stored: 1, missing: 1, failed: 1, stopped: None });
        assert_eq!(fake.take_calls().len(), 3);
        collect(&folder, &base, &body, day(2)).await;
        assert!(fake.take_calls().is_empty());
        collect(&folder, &base, &body, day(3)).await;
        assert_eq!(fake.take_calls(), ["Stock035420.svg"]);
        assert_eq!(shown(&folder, &["000660", "005930", "035420"]), ["005930"]);
    }

    #[tokio::test]
    async fn an_unsafe_replacement_never_overwrites_a_stored_logo() {
        let (fake, base) = spawn_fake().await;
        let shared = tempfile::tempdir().unwrap();
        let folder = LogoFolder::in_shared(shared.path());
        let body = common(&["005930"]);
        fake.set("005930", 200, LOGO);
        collect(&folder, &base, &body, day(1)).await;
        fake.set("005930", 200, SCRIPTED);
        assert_eq!(collect(&folder, &base, &body, day(1).add_days(30)).await.failed, 1);
        let code = StockCode::parse("005930").unwrap();
        assert_eq!(folder.read_shown(&[code]), [(code, LOGO.to_owned())]);
    }

    #[tokio::test]
    async fn a_refusal_stops_the_day_and_a_restart_does_not_ask_again() {
        for status in [403, 429] {
            let (fake, base) = spawn_fake().await;
            let shared = tempfile::tempdir().unwrap();
            let folder = LogoFolder::in_shared(shared.path());
            let body = common(&["000660", "005930", "035420"]);
            fake.set("000660", 200, LOGO);
            fake.set("005930", status, "");
            assert_eq!(collect(&folder, &base, &body, day(2)).await.stopped, Some(StopReason::Refused(status)));
            assert_eq!(fake.take_calls(), ["Stock000660.svg", "Stock005930.svg"]);
            assert_eq!(collect(&folder, &base, &body, day(2)).await.stopped, Some(StopReason::StoppedEarlier));
            assert!(fake.take_calls().is_empty());
            assert_eq!(shown(&folder, &["000660"]), ["000660"]);
            collect(&folder, &base, &body, day(3)).await;
            assert_eq!(fake.take_calls(), ["Stock005930.svg"]);
        }
    }

    #[tokio::test]
    async fn ten_failures_in_a_row_stop_the_day() {
        let (fake, base) = spawn_fake().await;
        let shared = tempfile::tempdir().unwrap();
        let folder = LogoFolder::in_shared(shared.path());
        let codes: Vec<String> = (0..15).map(|number| format!("{:05}0", 10_000 + number)).collect();
        for code in &codes {
            fake.set(code, 503, "");
        }
        let body = common(&codes.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(collect(&folder, &base, &body, day(2)).await, DayOutcome { stored: 0, missing: 0, failed: 10, stopped: Some(StopReason::RepeatedFailures) });
        assert_eq!(fake.take_calls().len(), 10);
    }

    #[tokio::test]
    async fn hidden_symbols_are_not_asked_for() {
        let (fake, base) = spawn_fake().await;
        let shared = tempfile::tempdir().unwrap();
        let folder = LogoFolder::in_shared(shared.path());
        std::fs::create_dir_all(folder.root()).unwrap();
        std::fs::write(folder.root().join(server::symbol_logos::HIDDEN_FILE), "005930\n").unwrap();
        collect(&folder, &base, &common(&["000660", "005930"]), day(2)).await;
        assert_eq!(fake.take_calls(), ["Stock000660.svg"]);
    }

    #[test]
    fn only_the_official_or_a_loopback_address_is_accepted_and_the_spacing_is_fixed_for_the_official_one() {
        let load = |raw: &[&str]| RunConfig::load(&Arguments::parse(&raw.iter().map(|text| (*text).to_owned()).collect::<Vec<_>>(), &RUN_SPEC).unwrap());
        assert_eq!(load(&["--data", "/tmp/data"]).unwrap().shared_dir, Path::new("/tmp/data/shared"));
        assert!(load(&["--logo-base-url", "https://example.com"]).is_err());
        assert!(load(&["--spacing-millis", "1"]).is_err());
        assert_eq!(load(&["--logo-base-url", "http://127.0.0.1:9", "--spacing-millis", "1"]).unwrap().spacing, Duration::from_millis(1));
    }
}
