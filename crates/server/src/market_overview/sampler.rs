use std::path::PathBuf;
use std::sync::Arc;

use domain::{KstTime, TimeOfDay};

use super::cards::capture_intraday_flow_snapshots;
use super::derived::capture_derived_snapshots;
use super::futures_days::{FuturesDayRecord, ledger_path, record_day};
use super::pro::capture_pro_snapshots;
use super::samples::{Sample, SampleValue};
use super::session::{SAMPLE_INTERVAL_SECS, is_futures_close_confirm_minute, is_futures_sampling_minute, is_sampling_minute, minute_floor, observation_day};
use super::snapshot_store::SNAPSHOT_SAVE_INTERVAL_SECS;
use super::{futures_flow_source, overview_source};
use crate::api::Market;
use crate::http::AppState;
use crate::market_source::{FuturesFlowSource, FuturesNet, IndexFutures, IntradayProgram, InvestorNetEok, OverviewSource, Priority};

const MARKETS: [Market; 2] = [Market::Kospi, Market::Kosdaq];
const MILLION_WON_PER_EOK: f64 = 100.0;

const fn at_hm(hour: u32, minute: u32) -> TimeOfDay {
    match TimeOfDay::hms(hour, minute, 0) {
        Some(time) => time,
        None => panic!("올바른 시각"),
    }
}

const SNAPSHOT_WINDOW_START: TimeOfDay = at_hm(8, 0);
const SNAPSHOT_WINDOW_END: TimeOfDay = at_hm(20, 5);
const REGULAR_CLOSE_START: TimeOfDay = at_hm(15, 30);
const REGULAR_CLOSE_END: TimeOfDay = at_hm(15, 36);
const AFTER_CLOSE_START: TimeOfDay = at_hm(20, 0);
const AFTER_CLOSE_END: TimeOfDay = at_hm(20, 5);

fn is_close_checkpoint(time: TimeOfDay) -> bool {
    (REGULAR_CLOSE_START..=REGULAR_CLOSE_END).contains(&time)
        || (AFTER_CLOSE_START..=AFTER_CLOSE_END).contains(&time)
}

pub fn start(state: Arc<AppState>, dir: PathBuf) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        tokio::join!(run(state.clone(), dir), run_snapshot_saver(state));
    })
}

async fn run_snapshot_saver(st: Arc<AppState>) {
    loop {
        let now = st.clock.now();
        let next = KstTime::from_unix(now.unix().div_euclid(SNAPSHOT_SAVE_INTERVAL_SECS) * SNAPSHOT_SAVE_INTERVAL_SECS + SNAPSHOT_SAVE_INTERVAL_SECS);
        st.clock.sleep_until(next).await;
        let now = st.clock.now();
        let day = observation_day(now);
        if !crate::calendar::is_trading_day(&st.collector_paths.snapshot(), day) {
            continue;
        }
        let time = now.kst_time_of_day();
        if time < SNAPSHOT_WINDOW_START || time > SNAPSHOT_WINDOW_END {
            continue;
        }
        let force = is_close_checkpoint(time);
        capture_derived_snapshots(&st, now, force).await;
        capture_pro_snapshots(&st, now, force).await;
        capture_intraday_flow_snapshots(&st, now, force).await;
    }
}

async fn run(st: Arc<AppState>, dir: PathBuf) {
    let futures_root = dir.parent().unwrap_or(&dir).to_path_buf();
    st.market_overview.set_futures_days_root(futures_root.clone());
    st.market_overview.samples.open(dir, st.clock.now()).await;
    loop {
        st.clock.sleep_until(KstTime::from_unix(minute_floor(st.clock.now()).unix() + SAMPLE_INTERVAL_SECS)).await;
        let now = st.clock.now();
        st.market_overview.samples.roll_over(now).await;
        if st.shared_data.market_samples_ready_for(observation_day(now)) {
            continue;
        }
        let mark = minute_floor(now);
        let spot_active = is_sampling_minute(mark) && overview_source(&st).source.is_open();
        let futures_source = futures_flow_source(&st).filter(|source| source.is_open());
        let futures_active = is_futures_sampling_minute(mark) && futures_source.is_some();
        tokio::join!(
            async {
                if spot_active {
                    tokio::join!(
                        take(&st, Market::Kospi, mark, now, Kind::Investors),
                        take(&st, Market::Kospi, mark, now, Kind::Program),
                        take(&st, Market::Kosdaq, mark, now, Kind::Investors),
                        take(&st, Market::Kosdaq, mark, now, Kind::Program),
                    );
                }
            },
            async {
                if futures_active && let Some(source) = futures_source.as_deref() {
                    take_futures(&st, source, mark, now).await;
                }
            }
        );
        if is_futures_close_confirm_minute(mark)
            && futures_source.is_some()
            && let Some(sample) = st.market_overview.samples.latest_futures(now, IndexFutures::Kospi200)
            && let Some(record) = FuturesDayRecord::from_sample(observation_day(now), &sample)
            && let Err(e) = record_day(&ledger_path(&futures_root), record)
        {
            tracing::error!(error = %e, "지수선물 일별 원장을 쓰지 못했습니다");
        }
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Investors,
    Program,
}

async fn take_futures(st: &AppState, source: &dyn FuturesFlowSource, mark: KstTime, now: KstTime) {
    let started = st.market_overview.samples.ticket();
    if let Some(value) = futures(source, IndexFutures::Kospi200).await {
        st.market_overview.samples.record(now, Sample { at: mark.unix(), received_at: st.clock.now().unix(), market: Market::Kospi, value }, started).await;
    }
}

async fn take(st: &AppState, market: Market, mark: KstTime, now: KstTime, kind: Kind) {
    debug_assert!(MARKETS.contains(&market));
    let started = st.market_overview.samples.ticket();
    let picked = overview_source(st);
    let value = match kind {
        Kind::Investors => investors(&*picked.source, market, now).await,
        Kind::Program => program(&*picked.source, market, now).await,
    };
    if overview_source(st).broker != picked.broker {
        tracing::info!(?market, "받는 증권사가 바뀌기 전에 시작한 장중 표본이라 쌓지 않습니다");
        return;
    }
    if let Some(value) = value {
        st.market_overview.samples.record(now, Sample { at: mark.unix(), received_at: st.clock.now().unix(), market, value }, started).await;
    }
}

pub async fn investors(source: &dyn OverviewSource, market: Market, now: KstTime) -> Option<SampleValue> {
    match source.intraday_investors(market, now, Priority::Background).await {
        Ok(net) => net.map(|InvestorNetEok { individual, foreign, institution }| SampleValue::Investors { individual_eok: individual, foreign_eok: foreign, institution_eok: institution }),
        Err(e) => {
            tracing::warn!(?market, reason = %e, "장중 업종별 투자자 표본을 받지 못했습니다. 이 분의 표본은 비웁니다");
            None
        }
    }
}

fn million_won(eok: f64) -> i64 {
    (eok * MILLION_WON_PER_EOK).round() as i64
}

pub async fn program(source: &dyn OverviewSource, market: Market, now: KstTime) -> Option<SampleValue> {
    match source.intraday_program(market, now, Priority::Background).await {
        Ok(latest) => latest.map(|IntradayProgram { total_eok, split }| SampleValue::Program {
            arbitrage_million_won: split.map(|s| million_won(s.arbitrage_eok)),
            non_arbitrage_million_won: split.map(|s| million_won(s.non_arbitrage_eok)),
            total_million_won: million_won(total_eok),
        }),
        Err(e) => {
            tracing::warn!(?market, reason = %e, "장중 프로그램 매매 표본을 받지 못했습니다. 이 분의 표본은 비웁니다");
            None
        }
    }
}

pub async fn futures(source: &dyn FuturesFlowSource, index: IndexFutures) -> Option<SampleValue> {
    match source.intraday_futures(index, Priority::Background).await {
        Ok(net) => net.map(
            |FuturesNet {
                 individual_million_won,
                 foreign_million_won,
                 institution_million_won,
                 individual_contracts,
                 foreign_contracts,
                 institution_contracts,
             }| SampleValue::Futures {
                index,
                individual_million_won,
                foreign_million_won,
                institution_million_won,
                individual_contracts,
                foreign_contracts,
                institution_contracts,
            },
        ),
        Err(e) => {
            tracing::warn!(?index, reason = %e, "장중 지수선물 투자자 표본을 받지 못했습니다. 이 분의 표본은 비웁니다");
            None
        }
    }
}
