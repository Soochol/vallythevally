use std::time::Duration;

use domain::{KstDate, KstTime, StockCode, Symbol, SymbolKind, TimeOfDay};
use reqwest::StatusCode;
use tokio::sync::watch;

use super::store::{AttemptOutcome, LogoFolder};
use super::svg::{MAX_LOGO_BYTES, checked_svg};
use crate::clock::{Clock, next_daily};
use crate::symbols::Directory;

pub const DEFAULT_LOGO_BASE_URL: &str = "https://ssl.pstatic.net";
pub const COLLECT_AT: TimeOfDay = match TimeOfDay::hms(5, 30, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
pub const CALL_SPACING: Duration = Duration::from_millis(500);
pub const MAX_CONSECUTIVE_FAILURES: usize = 10;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

pub struct LogoClient {
    http: reqwest::Client,
    base: String,
}

enum Fetched {
    Logo(String),
    Missing,
    Refused(StatusCode),
    Failed(String),
}

impl LogoClient {
    pub fn new(base: String) -> Result<LogoClient, reqwest::Error> {
        let http = reqwest::Client::builder().tls_backend_native().user_agent(concat!("vallythevally/", env!("CARGO_PKG_VERSION"))).timeout(REQUEST_TIMEOUT).redirect(reqwest::redirect::Policy::none()).build()?;
        Ok(LogoClient { http, base })
    }

    async fn fetch(&self, code: StockCode) -> Fetched {
        let url = format!("{}/imgstock/fn/real/logo/stock/Stock{}.svg", self.base, code.as_str());
        let response = match self.http.get(url).send().await {
            Ok(response) => response,
            Err(error) => return Fetched::Failed(format!("요청에 실패했습니다: {}", error.without_url())),
        };
        match response.status() {
            StatusCode::NOT_FOUND => return Fetched::Missing,
            status @ (StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS) => return Fetched::Refused(status),
            status if status != StatusCode::OK => return Fetched::Failed(format!("HTTP {}", status.as_u16())),
            _ => {}
        }
        match limited_body(response).await.and_then(|body| checked_svg(&body).map(str::to_owned)) {
            Ok(svg) => Fetched::Logo(svg),
            Err(reason) => Fetched::Failed(reason),
        }
    }
}

async fn limited_body(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| format!("응답을 끝까지 받지 못했습니다: {}", error.without_url()))? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_LOGO_BYTES {
            return Err(format!("응답이 {MAX_LOGO_BYTES}바이트를 넘습니다"));
        }
    }
    Ok(body)
}

#[derive(Debug, Clone, Copy)]
pub struct LogoSchedule {
    pub collect_at: TimeOfDay,
    pub spacing: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    Refused(u16),
    RepeatedFailures,
    StoppedEarlier,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DayOutcome {
    pub stored: usize,
    pub missing: usize,
    pub failed: usize,
    pub stopped: Option<StopReason>,
}

async fn wait_stop(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|stopped| *stopped).await;
}

pub async fn run_loop(clock: Clock, mut listing: watch::Receiver<Option<std::sync::Arc<Directory>>>, folder: LogoFolder, client: LogoClient, schedule: LogoSchedule, mut stop: watch::Receiver<bool>) {
    loop {
        let listed = tokio::select! {
            biased;
            _ = wait_stop(&mut stop) => return,
            ready = listing.wait_for(Option::is_some) => match ready {
                Ok(directory) => directory.clone().expect("Some을 기다렸다"),
                Err(_) => return,
            },
        };
        let now = clock.now();
        let today = now.kst_date();
        if now >= KstTime::from_kst_civil(today, schedule.collect_at) {
            collect_day(&folder, &client, &listed, today, schedule.spacing, &mut stop).await;
            if *stop.borrow() {
                return;
            }
        }
        let wake_at = next_daily(clock.now(), schedule.collect_at);
        tokio::select! {
            biased;
            _ = wait_stop(&mut stop) => return,
            _ = clock.sleep_until(wake_at) => {}
        }
    }
}

fn company_codes(listed: &Directory) -> Vec<StockCode> {
    let mut codes: Vec<StockCode> = listed
        .all()
        .filter(|info| matches!(info.kind, SymbolKind::Common | SymbolKind::Preferred))
        .filter_map(|info| match info.symbol {
            Symbol::Stock(code) => Some(code),
            Symbol::Index(_) => None,
        })
        .collect();
    codes.sort();
    codes
}

pub async fn collect_day(folder: &LogoFolder, client: &LogoClient, listed: &Directory, today: KstDate, spacing: Duration, stop: &mut watch::Receiver<bool>) -> DayOutcome {
    let mut attempts = folder.load_attempts();
    let mut outcome = DayOutcome::default();
    if attempts.is_stopped_on(today) {
        outcome.stopped = Some(StopReason::StoppedEarlier);
        return outcome;
    }
    let hidden = folder.hidden();
    let pending: Vec<StockCode> = company_codes(listed).into_iter().filter(|code| !hidden.hides(*code) && attempts.is_due(*code, today)).collect();
    if pending.is_empty() {
        return outcome;
    }
    tracing::info!(date = %today, count = pending.len(), "종목 로고를 받습니다");
    let mut consecutive_failures = 0;
    let mut last_finished: Option<tokio::time::Instant> = None;
    for code in pending {
        if let Some(last) = last_finished {
            tokio::select! {
                biased;
                _ = wait_stop(stop) => break,
                _ = tokio::time::sleep_until(last + spacing) => {}
            }
        }
        let fetched = tokio::select! {
            biased;
            _ = wait_stop(stop) => break,
            fetched = client.fetch(code) => fetched,
        };
        last_finished = Some(tokio::time::Instant::now());
        let attempt = match fetched {
            Fetched::Logo(svg) => match folder.save_logo(code, &svg) {
                Ok(()) => AttemptOutcome::Stored,
                Err(error) => {
                    tracing::warn!(symbol = code.as_str(), %error, "종목 로고를 저장하지 못했습니다");
                    AttemptOutcome::Failed
                }
            },
            Fetched::Missing => AttemptOutcome::Missing,
            Fetched::Refused(status) => {
                outcome.stopped = Some(StopReason::Refused(status.as_u16()));
                AttemptOutcome::Failed
            }
            Fetched::Failed(reason) => {
                tracing::warn!(symbol = code.as_str(), %reason, "종목 로고를 받지 못했습니다. 이전 로고를 그대로 둡니다");
                AttemptOutcome::Failed
            }
        };
        attempts.record(code, today, attempt);
        match attempt {
            AttemptOutcome::Stored => outcome.stored += 1,
            AttemptOutcome::Missing => outcome.missing += 1,
            AttemptOutcome::Failed => outcome.failed += 1,
        }
        consecutive_failures = if attempt == AttemptOutcome::Failed { consecutive_failures + 1 } else { 0 };
        if outcome.stopped.is_none() && consecutive_failures >= MAX_CONSECUTIVE_FAILURES {
            outcome.stopped = Some(StopReason::RepeatedFailures);
        }
        if outcome.stopped.is_some() {
            attempts.stop(today);
        }
        if let Err(error) = folder.save_attempts(&attempts) {
            tracing::error!(%error, "종목 로고 시도 기록을 저장하지 못해 오늘 수집을 멈춥니다");
            break;
        }
        if let Some(reason) = outcome.stopped {
            tracing::error!(?reason, "종목 로고 수집을 오늘은 멈춥니다. 받은 로고는 그대로 씁니다");
            break;
        }
    }
    tracing::info!(date = %today, stored = outcome.stored, missing = outcome.missing, failed = outcome.failed, "종목 로고 수집을 마쳤습니다");
    outcome
}
