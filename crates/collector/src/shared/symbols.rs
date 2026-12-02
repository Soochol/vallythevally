use std::sync::Mutex;

use domain::{KstTime, TimeOfDay};
use serde_json::Value;
use server::kiwoom::rest::Priority;
use server::shared_data::{Board, Broker, DataKind, Header, SNAPSHOT_EXTENSION, SourceKey, SymbolsBody, data_path, write_snapshot};
use server::symbols::fetch_listing_rows;

use super::job::{JobCall, JobError, JobFuture, JobWindow, SharedJob};

const RETRY_SECS: i64 = 300;
const MAX_SHRINK_PERCENT: usize = 3;

fn shrank_too_much(previous_count: usize, count: usize) -> bool {
    previous_count.saturating_sub(count) * 100 > previous_count * MAX_SHRINK_PERCENT
}

fn previous_count(shared_dir: &std::path::Path) -> Option<usize> {
    let board = Board::<SymbolsBody>::new(DataKind::Symbols);
    board.poll(shared_dir);
    board.current().map(|loaded| loaded.body.rows.len())
}
const LISTING_AT: TimeOfDay = match TimeOfDay::hms(7, 30, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const END_OF_WINDOW: TimeOfDay = match TimeOfDay::hms(23, 59, 59) {
    Some(time) => time,
    None => unreachable!(),
};

#[derive(Default)]
pub(super) struct SymbolsJob {
    retry_at: Mutex<Option<KstTime>>,
}

impl SymbolsJob {
    fn waiting_for_retry(&self, now: KstTime) -> bool {
        self.retry_at.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some_and(|retry_at| now < retry_at)
    }

    fn retry_after(&self, retry_at: Option<KstTime>) {
        *self.retry_at.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = retry_at;
    }
}

impl SharedJob for SymbolsJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: LISTING_AT, end: END_OF_WINDOW }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom]
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        match options.is_null() {
            true => Ok(()),
            false => Err("symbols는 선택값을 받지 않습니다".to_owned()),
        }
    }

    fn runs_in_pool(&self) -> bool {
        true
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let Some(kiwoom) = call.market.kiwoom() else { return Err(JobError("symbols는 키움 키만 받습니다".to_owned())) };
            if !call.slice.owns(0) {
                return Ok(());
            }
            let today = call.observation_date.yyyymmdd();
            if data_path(call.shared_dir, DataKind::Symbols, &today, SNAPSHOT_EXTENSION).exists() {
                return Ok(());
            }
            let now = call.clock.now();
            if self.waiting_for_retry(now) {
                return Ok(());
            }
            let refuse = |reason: String| {
                self.retry_after(Some(KstTime::from_unix(now.unix() + RETRY_SECS)));
                Err(JobError(reason))
            };
            let pages = match fetch_listing_rows(&kiwoom, Priority::Background).await {
                Ok(pages) if pages.rows.is_empty() => return refuse("키움 종목 목록이 비어 있습니다".to_owned()),
                Ok(pages) if pages.stopped_at_page_limit_with_pages_left => return refuse(format!("키움 종목 목록이 쪽 한도에서 잘렸습니다({}행)", pages.rows.len())),
                Ok(pages) => match previous_count(call.shared_dir) {
                    Some(previous) if shrank_too_much(previous, pages.rows.len()) => return refuse(format!("키움 종목 목록이 이전 {previous}행에서 {}행으로 크게 줄었습니다", pages.rows.len())),
                    _ => pages,
                },
                Err(error) => {
                    self.retry_after(Some(KstTime::from_unix(now.unix() + RETRY_SECS)));
                    return Err(JobError(format!("키움 종목 목록을 받지 못했습니다: {error}")));
                }
            };
            self.retry_after(None);
            let header = Header::new(DataKind::Symbols, call.observation_date, now.unix(), call.clock.now().unix(), vec![SourceKey { key_name: call.key.as_str().to_owned(), broker: Broker::Kiwoom }]);
            write_snapshot(call.shared_dir, header, SymbolsBody::of(&pages.rows)).map_err(|error| JobError(format!("공용 자료를 쓰지 못했습니다: {error}")))?;
            Ok(())
        })
    }
}
