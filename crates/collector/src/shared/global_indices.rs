use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use broker_io::kis::overseas_index::{KisOverseasIndices, OVERSEAS_INDEX_TARGETS};
use broker_io::market_source::Priority;
use browser_contract::UnixSeconds;
use browser_contract::market_overview::{GlobalIndexId, GlobalIndexQuote};
use domain::TimeOfDay;
use serde_json::Value;
use shared_data::{
    Broker, DataKind, GlobalIndicesBody, Header, SNAPSHOT_EXTENSION, SourceKey, newest_file, read_snapshot, write_snapshot,
};

use super::job::{JobCall, JobError, JobFuture, JobWindow, Market, SharedJob};

const OPENS_AT: TimeOfDay = match TimeOfDay::hms(0, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const CLOSES_AT: TimeOfDay = match TimeOfDay::hms(23, 59, 59) {
    Some(time) => time,
    None => unreachable!(),
};
const GLOBAL_INDICES_PERIOD_SECS: u64 = 30;

#[derive(Default)]
struct SeedState {
    seeded: bool,
    quotes: BTreeMap<GlobalIndexId, GlobalIndexQuote>,
}

#[derive(Default)]
pub struct GlobalIndicesJob {
    state: Mutex<SeedState>,
}

impl GlobalIndicesJob {
    fn seed_once(&self, shared_dir: &Path) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.seeded {
            return;
        }
        state.seeded = true;
        let Some(path) = newest_file(shared_dir, DataKind::GlobalIndices, SNAPSHOT_EXTENSION) else {
            return;
        };
        if let Ok(loaded) = read_snapshot::<GlobalIndicesBody>(&path, DataKind::GlobalIndices) {
            for quote in loaded.body.items {
                state.quotes.insert(quote.id, quote);
            }
        }
    }
}

impl SharedJob for GlobalIndicesJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: OPENS_AT, end: CLOSES_AT }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kis]
    }

    fn default_period_secs(&self) -> u64 {
        GLOBAL_INDICES_PERIOD_SECS
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        match options.is_null() {
            true => Ok(()),
            false => Err("global_indices는 선택값을 받지 않습니다".to_owned()),
        }
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let rest = match call.market {
                Market::Kis(Some(rest)) => rest.clone(),
                Market::Kis(None) => return Err(JobError("이 한투 키의 공용 자료 자식에는 한투 세션이 없습니다".to_owned())),
                Market::Kiwoom(_) | Market::Pool(_) => return Err(JobError("global_indices는 한투 키만 받습니다".to_owned())),
            };
            if !call.slice.owns(0) {
                return Ok(());
            }
            self.seed_once(call.shared_dir);
            let client = KisOverseasIndices::new(rest);
            let now_kst = call.clock.now();
            let today = now_kst.kst_date();
            let now = UnixSeconds(now_kst.unix());
            let results = futures::future::join_all(OVERSEAS_INDEX_TARGETS.into_iter().map(|target| {
                let client = &client;
                async move { (target, client.fetch_one(target, today, now, Priority::Background).await) }
            }))
            .await;

            let mut ok_count = 0usize;
            let mut failed_count = 0usize;
            let items: Vec<GlobalIndexQuote> = {
                let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                for (target, result) in results {
                    match result {
                        Ok(Some(quote)) => {
                            ok_count += 1;
                            state.quotes.insert(quote.id, quote);
                        }
                        Ok(None) => {
                            tracing::warn!(id = ?target.id, code = target.code, "해외 지수 응답이 비어 이전 값을 둡니다");
                        }
                        Err(error) => {
                            failed_count += 1;
                            tracing::warn!(id = ?target.id, code = target.code, %error, "해외 지수를 받지 못해 이전 값을 둡니다");
                        }
                    }
                }
                state.quotes.values().cloned().collect()
            };

            if !items.is_empty() && ok_count > 0 {
                let as_of = items.iter().map(|item| item.as_of.0).max().unwrap_or(now.0);
                let header = Header::new(
                    DataKind::GlobalIndices,
                    call.observation_date,
                    as_of,
                    now.0,
                    vec![SourceKey { key_name: call.key.as_str().to_owned(), broker: Broker::Kis }],
                );
                write_snapshot(call.shared_dir, header, GlobalIndicesBody { items })
                    .map_err(|error| JobError(format!("공용 자료를 쓰지 못했습니다: {error}")))?;
            }
            if ok_count == 0 && failed_count > 0 {
                return Err(JobError(format!("해외 지수 {failed_count}건을 모두 받지 못했습니다")));
            }
            Ok(())
        })
    }
}
