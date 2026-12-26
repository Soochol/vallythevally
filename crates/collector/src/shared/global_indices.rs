use broker_io::kis::overseas_index::{KisOverseasIndices, USD_KRW_TARGET};
use broker_io::market_source::Priority;
use browser_contract::UnixSeconds;
use domain::TimeOfDay;
use serde_json::Value;
use shared_data::{Broker, DataKind, GlobalIndicesBody, Header, SourceKey, write_snapshot};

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

pub struct GlobalIndicesJob;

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
            let client = KisOverseasIndices::new(rest);
            let now_kst = call.clock.now();
            let now = UnixSeconds(now_kst.unix());
            let quote = client
                .fetch_one(USD_KRW_TARGET, now_kst.kst_date(), now, Priority::Background)
                .await
                .map_err(|error| JobError(format!("원/달러를 받지 못했습니다: {error}")))?;
            let Some(quote) = quote else {
                tracing::warn!(code = USD_KRW_TARGET.code, "원/달러 응답이 비어 이전 값을 둡니다");
                return Ok(());
            };
            let header = Header::new(
                DataKind::GlobalIndices,
                call.observation_date,
                quote.as_of.0,
                now.0,
                vec![SourceKey { key_name: call.key.as_str().to_owned(), broker: Broker::Kis }],
            );
            write_snapshot(call.shared_dir, header, GlobalIndicesBody { items: vec![quote] })
                .map_err(|error| JobError(format!("공용 자료를 쓰지 못했습니다: {error}")))?;
            Ok(())
        })
    }
}
