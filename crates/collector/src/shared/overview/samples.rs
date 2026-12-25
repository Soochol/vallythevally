use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

use broker_io::kis::futures_flow::KisFuturesFlow;
use broker_io::kis::futures_master::{
    FuturesContract, FuturesMasterDownload, FuturesMasterError, HttpFuturesMasterDownload, load_kospi200_futures_master, select_near_month,
};
use broker_io::kis::futures_price::KisFuturesPrice;
use broker_io::kis::rest::KisRest;
use broker_io::market_source::{FuturesFlowSource, FuturesPriceSource, IndexFutures, OverviewFeature, OverviewSource, Priority};
use browser_contract::Market as ApiMarket;
use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;
use serde_json::Value;
use server::market_overview::{
    MarketOverview, SAMPLE_INTERVAL_SECS, Sample, SampleValue, confirm_futures_day, futures_price_open_at, futures_sample, investor_sample, is_futures_price_sampling_minute,
    is_futures_sampling_minute, is_sampling_minute, minute_floor, observation_day, program_sample,
};
use shared_data::{Broker, CollectorPaths};
use tokio::sync::OnceCell;

use super::{owns, pick_owner, source_of};
use crate::shared::job::{JobCall, JobError, JobFuture, JobWindow, Market, SharedJob, Slice};

pub(super) const SAMPLES_FOLDER: &str = "market-samples";
const SPOT_OPENS_AT: TimeOfDay = match TimeOfDay::hms(8, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const SPOT_CLOSES_AFTER: TimeOfDay = match TimeOfDay::hms(20, 1, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const FUTURES_OPENS_AT: TimeOfDay = match TimeOfDay::hms(8, 45, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const FUTURES_CLOSES_AFTER: TimeOfDay = match TimeOfDay::hms(16, 11, 0) {
    Some(time) => time,
    None => unreachable!(),
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum SpotKind {
    Investors,
    Program,
}

const SPOT_UNITS: [(ApiMarket, SpotKind); 4] = [
    (ApiMarket::Kospi, SpotKind::Investors),
    (ApiMarket::Kospi, SpotKind::Program),
    (ApiMarket::Kosdaq, SpotKind::Investors),
    (ApiMarket::Kosdaq, SpotKind::Program),
];
const FUTURES_UNIT_INDEX: u32 = 4;

fn owns_futures_unit(slice: Slice, peers: &[Broker], broker: Broker, unit: u32) -> bool {
    broker == Broker::Kis && pick_owner(slice, peers, unit, |peer| peer == Broker::Kis) == Some(slice.index)
}

fn reject_options(job_name: &str, options: &Value) -> Result<(), String> {
    match options.is_null() {
        true => Ok(()),
        false => Err(format!("{job_name}는 선택값을 받지 않습니다")),
    }
}

struct UnavailableFuturesMaster(String);

impl FuturesMasterDownload for UnavailableFuturesMaster {
    fn download_index_futures_master(&self) -> BoxFuture<'static, Result<Vec<u8>, FuturesMasterError>> {
        let message = self.0.clone();
        Box::pin(async move { Err(FuturesMasterError::Download(message)) })
    }
}

struct FuturesSampler {
    master: Arc<dyn FuturesMasterDownload>,
    cached_contract: tokio::sync::Mutex<Option<(KstDate, FuturesContract)>>,
    backfilled_day: Mutex<Option<KstDate>>,
}

impl FuturesSampler {
    fn with_master(master: Arc<dyn FuturesMasterDownload>) -> Self {
        FuturesSampler {
            master,
            cached_contract: tokio::sync::Mutex::new(None),
            backfilled_day: Mutex::new(None),
        }
    }

    async fn resolve_contract(&self, obs_day: KstDate) -> Option<FuturesContract> {
        let mut cache = self.cached_contract.lock().await;
        if let Some((day, contract)) = cache.as_ref()
            && *day == obs_day
        {
            return Some(contract.clone());
        }
        match load_kospi200_futures_master(self.master.as_ref()).await {
            Ok(contracts) => match select_near_month(&contracts, obs_day).cloned() {
                Some(contract) => {
                    *cache = Some((obs_day, contract.clone()));
                    Some(contract)
                }
                None => {
                    tracing::warn!(day = %obs_day, "한투 지수선물 마스터에서 근월물을 찾지 못했습니다");
                    None
                }
            },
            Err(error) => {
                tracing::warn!(day = %obs_day, %error, "한투 지수선물 마스터를 받지 못해 선물 가격 표본을 건너뜁니다");
                None
            }
        }
    }

    async fn collect_futures_flow(&self, samples: &server::market_overview::SampleBook, rest: &KisRest, call: &JobCall<'_>, now: KstTime, mark: KstTime) {
        let futures_source = KisFuturesFlow::new(rest.clone());
        if !is_futures_sampling_minute(mark) || !futures_source.is_open() {
            return;
        }
        let started = samples.ticket();
        if let Some(value) = futures_sample(&futures_source, IndexFutures::Kospi200).await {
            samples.record(now, Sample { at: mark.unix(), received_at: call.clock.now().unix(), market: ApiMarket::Kospi, value }, started).await;
        }
    }

    async fn collect_futures_price(&self, samples: &server::market_overview::SampleBook, rest: &KisRest, call: &JobCall<'_>, now: KstTime, mark: KstTime) {
        if !is_futures_price_sampling_minute(mark) {
            return;
        }
        let price_source = KisFuturesPrice::new(rest.clone());
        if !price_source.is_open() {
            return;
        }
        let obs_day = observation_day(now);
        let Some(contract) = self.resolve_contract(obs_day).await else {
            return;
        };
        let started = samples.ticket();
        let mut live_base_price = None;

        if !samples.has_futures_price_at(now, IndexFutures::Kospi200, mark) {
            match price_source.current_price(&contract, Priority::Background).await {
                Ok(quote) => {
                    live_base_price = Some(quote.base_price);
                    let sample = Sample {
                        at: mark.unix(),
                        received_at: call.clock.now().unix(),
                        market: ApiMarket::Kospi,
                        value: SampleValue::FuturesPrice {
                            index: IndexFutures::Kospi200,
                            contract_code: quote.contract_code,
                            contract_month: quote.contract_month,
                            price: quote.price,
                            base_price: quote.base_price,
                            basis: quote.basis,
                            open_interest: quote.open_interest,
                            volume: quote.volume,
                        },
                    };
                    samples.record(now, sample, started).await;
                }
                Err(error) => {
                    tracing::warn!(code = %contract.code, %error, "한투 지수선물 현재가를 받지 못해 이 분의 선물 가격 표본을 건너뜁니다");
                }
            }
        }

        let open = futures_price_open_at(obs_day);
        if mark <= open {
            return;
        }
        let up_to = KstTime::from_unix(mark.unix() - SAMPLE_INTERVAL_SECS);
        let missing_past = samples.missing_futures_price_minutes(now, IndexFutures::Kospi200, open, up_to);
        let already_backfilled = *self.backfilled_day.lock().unwrap_or_else(|e| e.into_inner()) == Some(obs_day);
        if missing_past.is_empty() || already_backfilled {
            return;
        }

        match price_source.minute_bars(&contract, obs_day, up_to.kst_time_of_day(), Priority::Background).await {
            Ok(backfill) => {
                let Some(base_price) = live_base_price.or_else(|| samples.latest_futures_price_base(now, IndexFutures::Kospi200)).or(backfill.base_price) else {
                    tracing::warn!(code = %contract.code, "한투 지수선물 기준가가 없어 분봉 보충을 미룹니다");
                    return;
                };
                let missing_set: HashSet<i64> = missing_past.into_iter().map(KstTime::unix).collect();
                let contract_month = contract.month_yyyymm();
                for bar in backfill.bars {
                    if !missing_set.contains(&bar.at.unix()) {
                        continue;
                    }
                    let sample = Sample {
                        at: bar.at.unix(),
                        received_at: call.clock.now().unix(),
                        market: ApiMarket::Kospi,
                        value: SampleValue::FuturesPrice {
                            index: IndexFutures::Kospi200,
                            contract_code: contract.code.clone(),
                            contract_month: contract_month.clone(),
                            price: bar.price,
                            base_price,
                            basis: None,
                            open_interest: None,
                            volume: bar.volume,
                        },
                    };
                    samples.record(now, sample, started).await;
                }
                *self.backfilled_day.lock().unwrap_or_else(|e| e.into_inner()) = Some(obs_day);
            }
            Err(error) => {
                tracing::warn!(code = %contract.code, %error, "한투 지수선물 분봉 보충을 받지 못해 다음 틱에서 다시 시도합니다");
            }
        }
    }

    async fn collect(&self, samples: &server::market_overview::SampleBook, rest: &KisRest, call: &JobCall<'_>, now: KstTime, mark: KstTime) {
        tokio::join!(
            self.collect_futures_flow(samples, rest, call, now, mark),
            self.collect_futures_price(samples, rest, call, now, mark),
        );
        confirm_futures_day(samples, call.shared_dir, mark, now);
    }
}

struct SamplesCore {
    book: MarketOverview,
    opened: OnceCell<()>,
    futures: FuturesSampler,
}

impl SamplesCore {
    fn with_master(master: Arc<dyn FuturesMasterDownload>) -> Self {
        SamplesCore {
            book: MarketOverview::default(),
            opened: OnceCell::new(),
            futures: FuturesSampler::with_master(master),
        }
    }

    async fn prepare(&self, shared_dir: &Path, now: KstTime) -> (&server::market_overview::SampleBook, KstTime) {
        let samples = &self.book.samples;
        self.opened.get_or_init(|| samples.open(shared_dir.join(SAMPLES_FOLDER), now)).await;
        samples.roll_over(now).await;
        (samples, minute_floor(now))
    }
}

pub struct IntradaySamplesJob(SamplesCore);

pub struct FuturesSamplesJob(SamplesCore);

pub(super) fn default_futures_master() -> Arc<dyn FuturesMasterDownload> {
    let base_url = server::config::kis_master_base_url_from_env();
    match HttpFuturesMasterDownload::new(base_url) {
        Ok(download) => Arc::new(download),
        Err(error) => {
            tracing::warn!(%error, "한투 지수선물 마스터 HTTP 클라이언트를 만들지 못했습니다");
            Arc::new(UnavailableFuturesMaster(error.to_string()))
        }
    }
}

impl Default for IntradaySamplesJob {
    fn default() -> Self {
        Self::with_master(default_futures_master())
    }
}

impl IntradaySamplesJob {
    pub fn with_master(master: Arc<dyn FuturesMasterDownload>) -> Self {
        IntradaySamplesJob(SamplesCore::with_master(master))
    }
}

impl Default for FuturesSamplesJob {
    fn default() -> Self {
        Self::with_master(default_futures_master())
    }
}

impl FuturesSamplesJob {
    pub fn with_master(master: Arc<dyn FuturesMasterDownload>) -> Self {
        FuturesSamplesJob(SamplesCore::with_master(master))
    }
}

async fn is_open_day(shared_dir: &std::path::Path, day: KstDate) -> bool {
    server::calendar::is_trading_day_async(CollectorPaths::shared_only(shared_dir.to_path_buf()), day).await
}

async fn spot_value_of(source: &dyn OverviewSource, market: ApiMarket, kind: SpotKind, now: KstTime) -> Option<SampleValue> {
    match kind {
        SpotKind::Investors => investor_sample(source, market, now).await,
        SpotKind::Program => program_sample(source, market, now).await,
    }
}

impl SharedJob for IntradaySamplesJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: SPOT_OPENS_AT, end: SPOT_CLOSES_AFTER }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom, Broker::Kis]
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        reject_options("intraday_samples", options)
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let (source, broker) = source_of(&call.market)?;
            let now = call.clock.now();
            let (samples, mark) = self.0.prepare(call.shared_dir, now).await;
            let kis_rest = match &call.market {
                Market::Kis(Some(rest)) => Some((*rest).clone()),
                _ => None,
            };
            if !is_open_day(call.shared_dir, observation_day(now)).await {
                return Ok(());
            }
            let spot_open = is_sampling_minute(mark) && source.is_open();
            let owns_futures = owns_futures_unit(call.slice, call.peers, broker, FUTURES_UNIT_INDEX);
            let mine: Vec<(ApiMarket, SpotKind)> = SPOT_UNITS
                .iter()
                .enumerate()
                .filter(|(unit, _)| spot_open && owns(call.slice, call.peers, *unit as u32, OverviewFeature::IntradayFlow))
                .map(|(_, pair)| *pair)
                .collect();
            let run_spot = async {
                if mine.is_empty() {
                    return;
                }
                let started = samples.ticket();
                let source_ref = source.as_ref();
                let taken = futures::future::join_all(mine.into_iter().map(|(market, kind)| async move { (market, spot_value_of(source_ref, market, kind, now).await) })).await;
                for (market, value) in taken {
                    if let Some(value) = value {
                        samples.record(now, Sample { at: mark.unix(), received_at: call.clock.now().unix(), market, value }, started).await;
                    }
                }
            };
            let run_futures = async {
                if owns_futures
                    && let Some(rest) = kis_rest.as_ref()
                {
                    self.0.futures.collect(samples, rest, &call, now, mark).await;
                }
            };
            tokio::join!(run_spot, run_futures);
            Ok(())
        })
    }
}

impl SharedJob for FuturesSamplesJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: FUTURES_OPENS_AT, end: FUTURES_CLOSES_AFTER }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kis]
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        reject_options("futures_samples", options)
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let rest = match &call.market {
                Market::Kis(Some(rest)) => (*rest).clone(),
                Market::Kis(None) => return Err(JobError("이 한투 키의 공용 자료 자식에는 한투 세션이 없습니다".to_owned())),
                Market::Kiwoom(_) | Market::Pool(_) => return Err(JobError("futures_samples는 한투 키만 받습니다".to_owned())),
            };
            if call.slice.index != 0 {
                return Ok(());
            }
            let now = call.clock.now();
            let (samples, mark) = self.0.prepare(call.shared_dir, now).await;
            if !is_open_day(call.shared_dir, observation_day(now)).await {
                return Ok(());
            }
            self.0.futures.collect(samples, &rest, &call, now, mark).await;
            Ok(())
        })
    }
}
