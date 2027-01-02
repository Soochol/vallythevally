use std::sync::Arc;

use domain::{KstDate, KstTime, SymbolInfo, TimeOfDay};
use tokio::sync::watch;

use crate::clock::{Clock, next_daily};
use super::Financials;
use super::client::Client;
use super::model::{Failure, Interrupt};
use super::store::{MARKET_DISCLOSURE_RETENTION_DAYS, MarketDisclosuresMeta, Store};

pub const MARKET_DISCLOSURE_BACKFILL_DAYS: i64 = 14;
pub const MARKET_DISCLOSURE_INCREMENTAL_DAYS: i64 = 1;
pub const MARKET_DISCLOSURE_INTRADAY_START_HOUR: u32 = 7;
pub const MARKET_DISCLOSURE_INTRADAY_END_HOUR: u32 = 20;
pub const MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS: i64 = 5 * 60;
pub const MARKET_DISCLOSURE_OFFHOURS_INTERVAL_SECS: i64 = 30 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MarketDisclosureSchedule {
    pub backfill_days: i64,
    pub incremental_days: i64,
    pub retention_days: i64,
    pub intraday_interval_secs: i64,
    pub offhours_interval_secs: i64,
}

impl Default for MarketDisclosureSchedule {
    fn default() -> Self {
        Self {
            backfill_days: MARKET_DISCLOSURE_BACKFILL_DAYS,
            incremental_days: MARKET_DISCLOSURE_INCREMENTAL_DAYS,
            retention_days: MARKET_DISCLOSURE_RETENTION_DAYS,
            intraday_interval_secs: MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS,
            offhours_interval_secs: MARKET_DISCLOSURE_OFFHOURS_INTERVAL_SECS,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarketDisclosureSyncOutcome {
    pub is_backfill: bool,
    pub bgn_de: String,
    pub end_de: String,
    pub fetched: usize,
    pub upserted: u64,
    pub pruned: u64,
}

pub fn is_intraday(now: KstTime) -> bool {
    let secs = now.kst_time_of_day().secs();
    (MARKET_DISCLOSURE_INTRADAY_START_HOUR * 3600..MARKET_DISCLOSURE_INTRADAY_END_HOUR * 3600).contains(&secs)
}

pub fn next_poll_at(now: KstTime, schedule: MarketDisclosureSchedule) -> KstTime {
    if is_intraday(now) {
        return now.plus_secs(schedule.intraday_interval_secs.max(1));
    }
    let candidate = now.plus_secs(schedule.offhours_interval_secs.max(1));
    let next_open = next_daily(
        now,
        TimeOfDay::hms(MARKET_DISCLOSURE_INTRADAY_START_HOUR, 0, 0).expect("유효한 장중 시작 시각"),
    );
    if candidate > next_open { next_open } else { candidate }
}

pub fn sync_window(
    today: KstDate,
    meta: Option<&MarketDisclosuresMeta>,
    schedule: MarketDisclosureSchedule,
) -> (bool, String, String, String) {
    let backfill_start = today.add_days(-schedule.backfill_days.max(0));
    let retention_start = today.add_days(-schedule.retention_days.max(0));
    let is_backfill = meta.and_then(|m| m.backfilled_through.as_deref()).is_none();
    let bgn_date = if is_backfill {
        backfill_start
    } else {
        let default_start = today.add_days(-schedule.incremental_days.max(0));
        match meta.and_then(|m| m.last_polled_at) {
            Some(last_polled_at) => {
                let catchup_start = KstTime::from_unix(last_polled_at).kst_date().add_days(-1);
                if catchup_start < default_start {
                    catchup_start.max(retention_start)
                } else {
                    default_start
                }
            }
            None => default_start,
        }
    };
    let prune_before = retention_start.yyyymmdd();
    (is_backfill, bgn_date.yyyymmdd(), today.yyyymmdd(), prune_before)
}

pub async fn sync_once(
    client: &Client,
    store: &Store,
    clock: &Clock,
    schedule: MarketDisclosureSchedule,
) -> Result<MarketDisclosureSyncOutcome, Failure> {
    match sync_once_checked(client, store, clock, schedule, || false).await {
        Ok(outcome) => Ok(outcome),
        Err(Interrupt::Failure(failure)) => Err(failure),
        Err(Interrupt::Halt(_)) => unreachable!(),
    }
}

async fn sync_once_checked(
    client: &Client,
    store: &Store,
    clock: &Clock,
    schedule: MarketDisclosureSchedule,
    is_halted: impl Fn() -> bool,
) -> Result<MarketDisclosureSyncOutcome, Interrupt> {
    let now = clock.now();
    let meta = store.market_disclosures_meta().await?;
    let (is_backfill, bgn_de, end_de, prune_before) = sync_window(now.kst_date(), meta.as_ref(), schedule);
    let rows = client.market_disclosures_checked(&bgn_de, &end_de, now.unix(), is_halted).await?;
    let fetched = rows.len();
    let write = store
        .upsert_market_disclosures(&rows, &prune_before, now.unix(), is_backfill.then_some(end_de.as_str()))
        .await?;
    store.save_announcements(&rows, None).await?;
    store.save_filings(&rows).await?;
    Ok(MarketDisclosureSyncOutcome {
        is_backfill,
        bgn_de,
        end_de,
        fetched,
        upserted: write.upserted,
        pruned: write.pruned,
    })
}

impl Financials {
    pub async fn sync_market_disclosures_once(
        &self,
        schedule: MarketDisclosureSchedule,
    ) -> Result<Option<MarketDisclosureSyncOutcome>, Failure> {
        let Some(client) = &self.client else { return Ok(None); };
        let store = self.store()?;
        if self.control.market_disclosures_held(Ok(store)).await {
            return Ok(None);
        }
        match sync_once_checked(client, store, &self.clock, schedule, || self.control.is_paused()).await {
            Ok(outcome) => Ok(Some(outcome)),
            Err(Interrupt::Halt(_)) => Ok(None),
            Err(Interrupt::Failure(failure)) => Err(failure),
        }
    }

    pub fn start_market_disclosures(
        self: &Arc<Self>,
        listings: watch::Receiver<Option<Vec<SymbolInfo>>>,
    ) -> tokio::task::JoinHandle<()> {
        self.start_market_disclosures_with_schedule(listings, MarketDisclosureSchedule::default())
    }

    pub fn start_market_disclosures_with_schedule(
        self: &Arc<Self>,
        mut listings: watch::Receiver<Option<Vec<SymbolInfo>>>,
        schedule: MarketDisclosureSchedule,
    ) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            loop {
                let has_listing = listings.borrow().is_some();
                if has_listing && service.may_write() {
                    match service.sync_market_disclosures_once(schedule).await {
                        Ok(Some(outcome)) => {
                            tracing::info!(
                                backfill = outcome.is_backfill,
                                bgn_de = %outcome.bgn_de,
                                end_de = %outcome.end_de,
                                fetched = outcome.fetched,
                                upserted = outcome.upserted,
                                pruned = outcome.pruned,
                                "시장 공시 레이더 동기화를 마쳤습니다"
                            );
                        }
                        Ok(None) => {}
                        Err(failure) => {
                            tracing::warn!(?failure, "시장 공시 레이더 동기화에 실패했습니다");
                        }
                    }
                }
                if has_listing {
                    let next = next_poll_at(service.clock.now(), schedule);
                    tokio::select! {
                        _ = service.clock.sleep_until(next) => {}
                        changed = listings.changed() => if changed.is_err() { break; },
                    }
                } else if listings.changed().await.is_err() {
                    break;
                }
            }
        })
    }
}
