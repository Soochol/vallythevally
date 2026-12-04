use std::path::Path;

use domain::{KstTime, TimeOfDay};
use serde_json::Value;
use server::api::Market as ApiMarket;
use server::kis::futures_flow::KisFuturesFlow;
use server::market_overview::{
    FuturesDayRecord, MarketOverview, Sample, SampleValue, futures_sample, investor_sample, is_futures_close_confirm_minute, is_futures_sampling_minute, is_sampling_minute, ledger_path,
    minute_floor, observation_day, program_sample, record_day,
};
use server::market_source::{FuturesFlowSource, IndexFutures, OverviewFeature, OverviewSource};
use server::shared_data::Broker;
use tokio::sync::OnceCell;

use super::{owns, source_of};
use crate::shared::job::{JobCall, JobFuture, JobWindow, Market, SharedJob, Slice};

const SAMPLES_FOLDER: &str = "market-samples";
const OPENS_AT: TimeOfDay = match TimeOfDay::hms(8, 45, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const CLOSES_AFTER: TimeOfDay = match TimeOfDay::hms(15, 47, 0) {
    Some(time) => time,
    None => unreachable!(),
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Investors,
    Program,
    Futures,
}

const UNITS: [(ApiMarket, Kind); 5] = [
    (ApiMarket::Kospi, Kind::Investors),
    (ApiMarket::Kospi, Kind::Program),
    (ApiMarket::Kosdaq, Kind::Investors),
    (ApiMarket::Kosdaq, Kind::Program),
    (ApiMarket::Kospi, Kind::Futures),
];
const FUTURES_UNIT_INDEX: u32 = 4;

struct FuturesOwner;

impl FuturesOwner {
    fn owns(slice: Slice, peers: &[Broker], broker: Broker, unit: u32) -> bool {
        if broker != Broker::Kis {
            return false;
        }
        let count = slice.count.max(1);
        if peers.len() != count as usize {
            return slice.owns(unit);
        }
        let preferred = unit % count;
        let owner = (0..count).map(|step| (preferred + step) % count).find(|candidate| peers[*candidate as usize] == Broker::Kis);
        owner == Some(slice.index)
    }
}

#[derive(Default)]
pub struct IntradaySamplesJob {
    book: MarketOverview,
    opened: OnceCell<()>,
}

async fn value_of(source: &dyn OverviewSource, futures_source: Option<&KisFuturesFlow>, market: ApiMarket, kind: Kind, now: KstTime) -> Option<SampleValue> {
    match kind {
        Kind::Investors => investor_sample(source, market, now).await,
        Kind::Program => program_sample(source, market, now).await,
        Kind::Futures => match futures_source {
            Some(futures) => futures_sample(futures, IndexFutures::Kospi200).await,
            None => None,
        },
    }
}

impl SharedJob for IntradaySamplesJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: OPENS_AT, end: CLOSES_AFTER }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom, Broker::Kis]
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        match options.is_null() {
            true => Ok(()),
            false => Err("intraday_samples는 선택값을 받지 않습니다".to_owned()),
        }
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let (source, broker) = source_of(&call.market)?;
            let now = call.clock.now();
            let samples = &self.book.samples;
            self.opened.get_or_init(|| samples.open(Path::new(call.shared_dir).join(SAMPLES_FOLDER), now)).await;
            samples.roll_over(now).await;
            let mark = minute_floor(now);
            let futures_source = match &call.market {
                Market::Kis(Some(rest)) => Some(KisFuturesFlow::new((*rest).clone())),
                _ => None,
            };
            let spot_open = is_sampling_minute(mark) && source.is_open();
            let futures_open = is_futures_sampling_minute(mark) && futures_source.as_ref().is_some_and(FuturesFlowSource::is_open);
            let owns_futures = FuturesOwner::owns(call.slice, call.peers, broker, FUTURES_UNIT_INDEX);
            let mine: Vec<(ApiMarket, Kind)> = UNITS
                .iter()
                .enumerate()
                .filter(|(unit, (_, kind))| match kind {
                    Kind::Investors | Kind::Program => spot_open && owns(call.slice, call.peers, *unit as u32, OverviewFeature::IntradayFlow),
                    Kind::Futures => futures_open && owns_futures,
                })
                .map(|(_, pair)| *pair)
                .collect();
            if !mine.is_empty() {
                let started = samples.ticket();
                let source_ref = source.as_ref();
                let futures_ref = futures_source.as_ref();
                let taken = futures::future::join_all(mine.into_iter().map(|(market, kind)| async move { (market, value_of(source_ref, futures_ref, market, kind, now).await) })).await;
                for (market, value) in taken {
                    if let Some(value) = value {
                        samples.record(now, Sample { at: mark.unix(), received_at: call.clock.now().unix(), market, value }, started).await;
                    }
                }
            }
            if is_futures_close_confirm_minute(mark)
                && owns_futures
                && futures_source.as_ref().is_some_and(FuturesFlowSource::is_open)
                && let Some(sample) = samples.latest_futures(now, IndexFutures::Kospi200)
                && let Some(record) = FuturesDayRecord::from_sample(observation_day(now), &sample)
                && let Err(e) = record_day(&ledger_path(call.shared_dir), record)
            {
                tracing::error!(error = %e, "지수선물 일별 원장을 쓰지 못했습니다");
            }
            Ok(())
        })
    }
}
