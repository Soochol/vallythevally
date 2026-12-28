pub mod config;
pub mod history;
pub mod model;
pub mod news_fetch;
pub mod report;
pub mod rules;
pub mod state;
pub mod store;
pub mod sync;
mod text;
pub mod theme_eval;

use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex as StdMutex};

use domain::{KstDate, KstTime, TimeOfDay};
use serde_json::Value;
use shared_data::{Broker, CollectorPaths};
use tokio::sync::Mutex;

use super::job::{JobCall, JobError, JobFuture, JobWindow, SharedJob};

pub use config::MoveReasonConfig;
pub use history::{run_summarize_cli, summarize_day, summarize_pending};
pub use model::{
    CommonStockQuote, EndCause, MoveDirection, MoveReasonEvent, NewsReason, NewsSourceKind, NewsTickStats,
    PeerMove, ReasonDetail, ReasonKind, SessionQuotes, ThemeGroup, ThemeReason, ThemeSource,
};
pub use news_fetch::{NewsBudget, NewsFetchOutput, NewsFetcher};
pub use report::{
    DailyReport, DirectionReport, HourBucket, NewsCallStats, StockReportRow, build_report, format_summary,
    run_report_cli, write_detail_tsv,
};
pub use rules::{ExtractedNews, StockNameIndex, extract_news_from_item, is_noise_headline};
pub use state::{ActiveSpan, MoveReasonTracker};
pub use store::{
    MOVE_REASONS_FOLDER, RECOMMENDED_THEMES_FILE, SharedInputs, append_events, events_path,
    load_common_stocks, load_kiwoom_themes, load_quotes_for_day, load_recommended_themes, read_events,
};
pub use sync::{
    CATALOG_PATH, CATALOG_TOKEN_ENV, CatalogSyncer, DEFAULT_API_URL, RECOMMENDED_THEMES_ETAG_FILE,
    SyncError, SyncOutcome, run_sync_cli,
};
pub use theme_eval::evaluate_themes;

const REGULAR_OPEN: TimeOfDay = match TimeOfDay::hms(9, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const RECORDING_END: TimeOfDay = match TimeOfDay::hms(20, 1, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const DEFAULT_PERIOD_SECS: u64 = 60;

#[derive(Clone, Copy)]
struct DayTimes {
    fresh_since: KstTime,
    regular_close: i64,
}

#[derive(Default)]
struct JobRuntime {
    day: Option<KstDate>,
    tracker: MoveReasonTracker,
    fetcher: NewsFetcher,
    times: Option<DayTimes>,
}

#[derive(Default)]
pub struct MoveReasonsJob {
    runtime: Mutex<JobRuntime>,
    inputs: Arc<StdMutex<SharedInputs>>,
}

const MAX_CLOSED_STREAK_DAYS: i64 = 14;

fn previous_market_close(paths: &CollectorPaths, today: KstDate) -> KstTime {
    let previous = (1..=MAX_CLOSED_STREAK_DAYS)
        .map(|back| today.add_days(-back))
        .find(|&date| server::calendar::is_trading_day(paths, date))
        .unwrap_or_else(|| today.add_days(-1));
    close_of(paths, previous)
}

fn close_of(paths: &CollectorPaths, date: KstDate) -> KstTime {
    let close_minute = server::calendar::trading_hours_for(paths, date).close_minute();
    KstTime::from_kst_civil(date, TimeOfDay::MIDNIGHT).plus_secs(i64::from(close_minute) * 60)
}

fn load_tracker_for_day(shared_dir: &Path, date: KstDate, config: &MoveReasonConfig) -> MoveReasonTracker {
    let path = events_path(shared_dir, date);
    match read_events(&path) {
        Ok(events) => MoveReasonTracker::replay(&events, config),
        Err(error) if error.kind() == io::ErrorKind::NotFound => MoveReasonTracker::new(),
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "기존 등락 이유 기록을 읽지 못해 새로 시작합니다");
            MoveReasonTracker::new()
        }
    }
}

fn summarize_history(call: JobCall<'_>) -> JobFuture<'_> {
    Box::pin(async move {
        if !call.slice.owns(0) {
            return Ok(());
        }
        let shared_dir = call.shared_dir.to_path_buf();
        let now = call.clock.now();
        tokio::task::spawn_blocking(move || summarize_pending(&shared_dir, now))
            .await
            .map_err(|error| JobError(format!("등락 이유 이력 정리 작업이 중단되었습니다: {error}")))?
            .map_err(|error| JobError(format!("등락 이유 이력을 정리하지 못했습니다: {error}")))
    })
}

impl SharedJob for MoveReasonsJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: REGULAR_OPEN, end: RECORDING_END }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom]
    }

    fn default_period_secs(&self) -> u64 {
        DEFAULT_PERIOD_SECS
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        MoveReasonConfig::from_options(options).map(|_| ())
    }

    fn before_window<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        summarize_history(call)
    }

    fn after_window<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        summarize_history(call)
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let Some(kiwoom) = call.market.kiwoom() else {
                return Err(JobError("move_reasons는 키움 키만 받습니다".to_owned()));
            };
            if !call.slice.owns(0) {
                return Ok(());
            }
            let config = MoveReasonConfig::from_options(call.options).map_err(JobError)?;
            let now = call.clock.now();
            let today = now.kst_date();
            let paths = CollectorPaths::shared_only(call.shared_dir.to_path_buf());
            if !server::calendar::is_trading_day_async(paths, today).await {
                return Ok(());
            }
            let tod = now.kst_time_of_day();
            if tod < REGULAR_OPEN || tod >= RECORDING_END {
                return Ok(());
            }

            let inputs_slot = Arc::clone(&self.inputs);
            let shared_dir_owned = call.shared_dir.to_path_buf();
            let recommended_override = config.recommended_themes_path.clone();
            let loaded = tokio::task::spawn_blocking(move || {
                let mut guard = inputs_slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                guard.poll_day(&shared_dir_owned, today, recommended_override.as_deref())
            })
            .await
            .map_err(|error| JobError(format!("공용 입력을 읽지 못했습니다: {error}")))?;

            let mut runtime = self.runtime.lock().await;
            if runtime.day != Some(today) {
                let shared_for_replay = call.shared_dir.to_path_buf();
                let cfg_for_replay = config.clone();
                runtime.tracker = tokio::task::spawn_blocking(move || {
                    load_tracker_for_day(&shared_for_replay, today, &cfg_for_replay)
                })
                .await
                .map_err(|error| JobError(format!("기존 기록을 복구하지 못했습니다: {error}")))?;
                runtime.fetcher.reset_for_day(today);
                runtime.day = Some(today);
                runtime.times = None;
            }
            let times = match runtime.times {
                Some(times) => times,
                None => {
                    let paths = CollectorPaths::shared_only(call.shared_dir.to_path_buf());
                    let times = tokio::task::spawn_blocking(move || DayTimes {
                        fresh_since: previous_market_close(&paths, today),
                        regular_close: close_of(&paths, today).unix(),
                    })
                    .await
                    .map_err(|error| JobError(format!("거래 시각을 찾지 못했습니다: {error}")))?;
                    runtime.times = Some(times);
                    times
                }
            };
            let session = SessionQuotes::split(loaded.quotes, now.unix(), times.regular_close);

            let fetch_output = if session.is_empty() {
                NewsFetchOutput::default()
            } else {
                let explained_news_codes = runtime.tracker.active_news_codes();
                let poll_ctx = news_fetch::NewsPollContext {
                    date: today,
                    now,
                    fresh_since: times.fresh_since,
                    quotes: &session.live,
                    explained_news_codes: &explained_news_codes,
                    stock_index: loaded.stock_index.as_ref(),
                    config: &config,
                };
                runtime.fetcher.poll_minute(&kiwoom, poll_ctx).await
            };
            runtime.tracker.record_news_hits(fetch_output.hits);

            let theme_reasons = evaluate_themes(&session.live, &loaded.themes, &config);
            let events = runtime.tracker.apply_minute(
                now.unix(),
                &session,
                &theme_reasons,
                &config,
                fetch_output.stats,
            );
            let shared_for_write = call.shared_dir.to_path_buf();
            tokio::task::spawn_blocking(move || append_events(&shared_for_write, today, &events))
                .await
                .map_err(|error| JobError(format!("등락 이유 기록 작업이 중단되었습니다: {error}")))?
                .map_err(|error| JobError(format!("등락 이유 기록을 쓰지 못했습니다: {error}")))?;
            Ok(())
        })
    }
}
