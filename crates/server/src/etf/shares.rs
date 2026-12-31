use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use domain::{KstDate, KstTime, StockCode, TimeOfDay, Weekday};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;
use ts_rs::TS;

use super::catalog::Catalog;
use super::EtfStyle;
use crate::api::{KstDate as ApiKstDate, UnixSeconds};
use crate::clock::Clock;
use crate::config::Secret;
use crate::http::{ApiFailure, AppState};

mod collect;
mod flow;
mod market;
mod query;

use collect::*;
use flow::*;
pub use collect::{FetchError, KrxClient, SharesCollectHost, SharesSchedule, SharesSource, StandaloneSharesHost, run_loop, start};
pub(super) use collect::start_with_spacing;
pub use market::{EtfLeverage, EtfLeverageExposure, EtfLeverageFund, EtfLeverageRow, EtfLeverageTarget};
pub(super) use market::FundDay;
pub(super) use query::{parse_days, parse_direction, parse_limit, parse_scope, parse_sort, parse_window};

pub const DEFAULT_KRX_BASE_URL: &str = "https://data-dbg.krx.co.kr";
pub const DEFAULT_BACKFILL_DAYS: u32 = 60;
pub const MAX_BACKFILL_DAYS: u32 = 250;
const STORED_SCHEMA_VERSION: u32 = 1;
const STATE_SCHEMA_VERSION: u32 = 2;
const UNPUBLISHED_WAIT_DAYS: i64 = 14;
const DAYS_DIR: &str = "days";
const STATE_FILE: &str = "state.json";
pub const CALL_SPACING: Duration = Duration::from_millis(500);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_EMPTY_LOOKBACK_DAYS: i64 = 420;
const SPARKLINE_LEN: usize = 10;

const MARKET_HOURS_START: TimeOfDay = match TimeOfDay::hms(8, 30, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};

const SCHEDULE_SLOTS: [TimeOfDay; 3] = [
    match TimeOfDay::hms(8, 15, 0) {
        Some(at) => at,
        None => panic!("올바른 시각"),
    },
    match TimeOfDay::hms(19, 10, 0) {
        Some(at) => at,
        None => panic!("올바른 시각"),
    },
    match TimeOfDay::hms(20, 30, 0) {
        Some(at) => at,
        None => panic!("올바른 시각"),
    },
];

const FIRST_SAME_DAY_SLOT: TimeOfDay = SCHEDULE_SLOTS[1];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfSharesState {
    NotConfigured,
    Backfilling,
    Ready,
    AuthFailed,
    RateLimited,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfSharesStatus {
    pub state: EtfSharesState,
    pub configured: bool,
    pub latest_date: Option<ApiKstDate>,
    pub first_date: Option<ApiKstDate>,
    pub collected_days: u32,
    pub backfill_target_days: u32,
    pub last_attempt_at: Option<UnixSeconds>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfFlowDirection {
    #[default]
    Inflow,
    Outflow,
    All,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfFlowScope {
    #[default]
    All,
    Catalog,
    Active,
    Passive,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfFlowSort {
    #[default]
    Amount,
    FlowRatio,
    SharePct,
    Aum,
    Streak,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfFlowSummary {
    pub total_etf_count: u32,
    #[ts(type = "number")]
    pub total_aum_won: i64,
    #[ts(type = "number")]
    pub total_net_flow_won: i64,
    pub inflow_etf_count: u32,
    pub outflow_etf_count: u32,
    #[ts(type = "number")]
    pub inflow_total_won: i64,
    #[ts(type = "number")]
    pub outflow_total_won: i64,
    pub top_inflow_code: Option<String>,
    pub top_inflow_name: Option<String>,
    #[ts(type = "number | null")]
    pub top_inflow_won: Option<i64>,
    pub top_outflow_code: Option<String>,
    pub top_outflow_name: Option<String>,
    #[ts(type = "number | null")]
    pub top_outflow_won: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfFlowRankRow {
    pub code: String,
    pub name: String,
    pub issuer: Option<String>,
    pub in_catalog: bool,
    pub style: Option<EtfStyle>,
    #[ts(type = "number")]
    pub listed_shares: u64,
    #[ts(type = "number")]
    pub share_change: i64,
    pub share_change_pct: Option<f64>,
    #[ts(type = "number")]
    pub net_flow_won: i64,
    #[ts(type = "number | null")]
    pub net_flow_1d_won: Option<i64>,
    #[ts(type = "number | null")]
    pub net_flow_5d_won: Option<i64>,
    #[ts(type = "number | null")]
    pub net_flow_20d_won: Option<i64>,
    pub flow_to_aum_pct: Option<f64>,
    #[ts(type = "number")]
    pub aum_won: u64,
    #[ts(type = "number")]
    pub market_cap_won: u64,
    pub nav: f64,
    #[ts(type = "number")]
    pub close_price: u64,
    pub premium_bps: Option<i32>,
    pub streak_days: i32,
    #[ts(type = "Array<number>")]
    pub sparkline_flow: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfFlowRanking {
    pub status: EtfSharesStatus,
    pub window: u32,
    pub direction: EtfFlowDirection,
    pub scope: EtfFlowScope,
    pub sort: EtfFlowSort,
    pub from_date: Option<ApiKstDate>,
    pub to_date: Option<ApiKstDate>,
    pub daily_dates: Vec<ApiKstDate>,
    pub summary: EtfFlowSummary,
    pub rows: Vec<EtfFlowRankRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfSharesLatest {
    pub date: ApiKstDate,
    #[ts(type = "number")]
    pub listed_shares: u64,
    #[ts(type = "number")]
    pub aum_won: u64,
    #[ts(type = "number")]
    pub market_cap_won: u64,
    pub nav: f64,
    #[ts(type = "number")]
    pub close_price: u64,
    pub premium_bps: Option<i32>,
    #[ts(type = "number | null")]
    pub net_flow_1d_won: Option<i64>,
    #[ts(type = "number | null")]
    pub net_flow_5d_won: Option<i64>,
    #[ts(type = "number | null")]
    pub net_flow_20d_won: Option<i64>,
    pub share_change_5d_pct: Option<f64>,
    pub share_change_20d_pct: Option<f64>,
    pub streak_days: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfSharesPoint {
    pub date: ApiKstDate,
    #[ts(type = "number")]
    pub listed_shares: u64,
    #[ts(type = "number")]
    pub share_delta: i64,
    #[ts(type = "number")]
    pub net_flow_won: i64,
    #[ts(type = "number")]
    pub cum_net_flow_won: i64,
    #[ts(type = "number")]
    pub aum_won: u64,
    #[ts(type = "number")]
    pub market_cap_won: u64,
    pub nav: f64,
    #[ts(type = "number")]
    pub close_price: u64,
    pub premium_bps: Option<i32>,
    #[ts(type = "number")]
    pub trading_value_won: u64,
    pub split_adjusted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfSharesSeries {
    pub status: EtfSharesStatus,
    pub code: String,
    pub name: Option<String>,
    pub in_catalog: bool,
    pub latest: Option<EtfSharesLatest>,
    pub points: Vec<EtfSharesPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSharesDay {
    schema_version: u32,
    date: String,
    rows: Vec<StoredSharesRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSharesRow {
    pub code: String,
    pub name: String,
    pub listed_shares: u64,
    pub aum_won: u64,
    pub market_cap_won: u64,
    pub nav: f64,
    pub close_price: u64,
    pub trading_value_won: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum StoredErrorKind {
    AuthFailed,
    RateLimited,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSharesError {
    kind: StoredErrorKind,
    message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSharesState {
    schema_version: u32,
    last_attempt_at: Option<i64>,
    empty_days: BTreeSet<String>,
    last_error: Option<StoredSharesError>,
}

impl StoredSharesState {
    fn with_trusted_empty_days(mut self) -> Self {
        if self.schema_version < STATE_SCHEMA_VERSION {
            self.empty_days.clear();
        }
        self
    }
}

#[derive(Debug, Clone)]
struct DayRecord {
    name: String,
    listed_shares: u64,
    aum_won: u64,
    market_cap_won: u64,
    nav: f64,
    close_price: u64,
    trading_value_won: u64,
}

#[derive(Debug, Clone)]
struct DailyFlowStep {
    date: KstDate,
    listed_shares: u64,
    share_delta: i64,
    net_flow_won: i64,
    aum_won: u64,
    market_cap_won: u64,
    nav: f64,
    close_price: u64,
    premium_bps: Option<i32>,
    trading_value_won: u64,
    split_adjusted: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct FundFlowHint {
    pub latest_aum_won: u64,
    pub net_flow_5d_won: Option<i64>,
}

struct SharesStore {
    configured: bool,
    backfill_target_days: u32,
    backfilling: bool,
    last_attempt_at: Option<UnixSeconds>,
    last_error: Option<StoredSharesError>,
    empty_days: BTreeSet<KstDate>,
    days: BTreeMap<KstDate, HashMap<StockCode, DayRecord>>,
    fund_hints: HashMap<StockCode, FundFlowHint>,
}

impl Default for SharesStore {
    fn default() -> Self {
        SharesStore {
            configured: false,
            backfill_target_days: 60,
            backfilling: false,
            last_attempt_at: None,
            last_error: None,
            empty_days: BTreeSet::new(),
            days: BTreeMap::new(),
            fund_hints: HashMap::new(),
        }
    }
}

pub struct EtfSharesBook {
    inner: RwLock<SharesStore>,
    finished_backfills: tokio::sync::watch::Sender<u64>,
}

impl Default for EtfSharesBook {
    fn default() -> Self {
        EtfSharesBook { inner: RwLock::new(SharesStore::default()), finished_backfills: tokio::sync::watch::Sender::default() }
    }
}

impl EtfSharesBook {
    pub fn fund_hint(&self, code: StockCode) -> Option<FundFlowHint> {
        self.inner.read().expect("ETF 좌수 잠금").fund_hints.get(&code).copied()
    }

    pub fn status(&self) -> EtfSharesStatus {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        status_of(&store)
    }

    pub fn flows(&self, catalog: &Catalog, window: u32, direction: EtfFlowDirection, scope: EtfFlowScope, sort: EtfFlowSort, limit: usize) -> EtfFlowRanking {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        let status = status_of(&store);
        let Some((&to_date, latest_map)) = store.days.iter().next_back() else {
            return EtfFlowRanking {
                status,
                window,
                direction,
                scope,
                sort,
                from_date: None,
                to_date: None,
                daily_dates: Vec::new(),
                summary: EtfFlowSummary::default(),
                rows: Vec::new(),
            };
        };

        let all_dates: Vec<KstDate> = store.days.keys().copied().collect();
        let from_idx = all_dates.len().saturating_sub(1 + window as usize);
        let from_date = all_dates.get(from_idx).copied();
        let dates_with_flow = &all_dates[1..];
        let sparkline_dates = &dates_with_flow[dates_with_flow.len().saturating_sub(SPARKLINE_LEN)..];
        let daily_dates = sparkline_dates.iter().copied().map(ApiKstDate).collect();

        let mut scoped_rows = Vec::with_capacity(latest_map.len());
        for (&code, latest) in latest_map {
            let catalog_fund = catalog.fund(code);
            let in_catalog = catalog_fund.is_some();
            let style = catalog_fund.map(|fund| fund.style);
            match scope {
                EtfFlowScope::All => {}
                EtfFlowScope::Catalog if !in_catalog => continue,
                EtfFlowScope::Active if style != Some(EtfStyle::Active) => continue,
                EtfFlowScope::Passive if style != Some(EtfStyle::Passive) => continue,
                _ => {}
            }

            let steps = compute_steps(&store.days, code);
            let Some(last_step) = steps.last() else { continue };
            let win_summary = summarize_window(&steps, window as usize);
            let net_flow_1d_won = window_net_flow(&steps, 1);
            let net_flow_5d_won = window_net_flow(&steps, 5);
            let net_flow_20d_won = window_net_flow(&steps, 20);
            let streak_days = compute_streak(&steps);
            let sparkline_flow = daily_flows(&steps, sparkline_dates);

            scoped_rows.push(EtfFlowRankRow {
                code: code.as_str().into(),
                name: catalog_fund.map(|fund| fund.name.clone()).unwrap_or_else(|| latest.name.clone()),
                issuer: catalog_fund.map(|fund| fund.issuer.clone()),
                in_catalog,
                style,
                listed_shares: last_step.listed_shares,
                share_change: win_summary.share_change,
                share_change_pct: win_summary.share_change_pct,
                net_flow_won: win_summary.net_flow_won,
                net_flow_1d_won,
                net_flow_5d_won,
                net_flow_20d_won,
                flow_to_aum_pct: win_summary.flow_to_aum_pct,
                aum_won: last_step.aum_won,
                market_cap_won: last_step.market_cap_won,
                nav: last_step.nav,
                close_price: last_step.close_price,
                premium_bps: last_step.premium_bps,
                streak_days,
                sparkline_flow,
            });
        }

        let summary = summarize_market(&scoped_rows);

        let mut rows: Vec<EtfFlowRankRow> = scoped_rows
            .into_iter()
            .filter(|row| match direction {
                EtfFlowDirection::Inflow => row.net_flow_won > 0,
                EtfFlowDirection::Outflow => row.net_flow_won < 0,
                EtfFlowDirection::All => true,
            })
            .collect();

        sort_flow_rows(&mut rows, direction, sort);
        rows.truncate(limit);

        EtfFlowRanking {
            status,
            window,
            direction,
            scope,
            sort,
            from_date: from_date.map(ApiKstDate),
            to_date: Some(ApiKstDate(to_date)),
            daily_dates,
            summary,
            rows,
        }
    }

    pub fn series(&self, catalog: &Catalog, code: StockCode, days_limit: usize) -> Option<EtfSharesSeries> {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        let status = status_of(&store);
        let catalog_fund = catalog.fund(code);
        let steps = compute_steps(&store.days, code);

        if steps.is_empty() {
            if catalog_fund.is_none() && !store.days.is_empty() {
                return None;
            }
            return Some(EtfSharesSeries {
                status,
                code: code.as_str().into(),
                name: catalog_fund.map(|fund| fund.name.clone()),
                in_catalog: catalog_fund.is_some(),
                latest: None,
                points: Vec::new(),
            });
        }

        let latest_name = store
            .days
            .values()
            .rev()
            .find_map(|day| day.get(&code).map(|row| row.name.clone()));
        let name = catalog_fund.map(|fund| fund.name.clone()).or(latest_name);

        let last = steps.last().expect("위에서 비어 있지 않음을 확인했다");
        let win5 = summarize_window(&steps, 5);
        let win20 = summarize_window(&steps, 20);
        let latest = EtfSharesLatest {
            date: ApiKstDate(last.date),
            listed_shares: last.listed_shares,
            aum_won: last.aum_won,
            market_cap_won: last.market_cap_won,
            nav: last.nav,
            close_price: last.close_price,
            premium_bps: last.premium_bps,
            net_flow_1d_won: window_net_flow(&steps, 1),
            net_flow_5d_won: window_net_flow(&steps, 5),
            net_flow_20d_won: window_net_flow(&steps, 20),
            share_change_5d_pct: win5.share_change_pct,
            share_change_20d_pct: win20.share_change_pct,
            streak_days: compute_streak(&steps),
        };

        let slice_start = steps.len().saturating_sub(days_limit);
        let mut cum: i64 = 0;
        let points = steps[slice_start..]
            .iter()
            .map(|step| {
                cum = cum.saturating_add(step.net_flow_won);
                EtfSharesPoint {
                    date: ApiKstDate(step.date),
                    listed_shares: step.listed_shares,
                    share_delta: step.share_delta,
                    net_flow_won: step.net_flow_won,
                    cum_net_flow_won: cum,
                    aum_won: step.aum_won,
                    market_cap_won: step.market_cap_won,
                    nav: step.nav,
                    close_price: step.close_price,
                    premium_bps: step.premium_bps,
                    trading_value_won: step.trading_value_won,
                    split_adjusted: step.split_adjusted,
                }
            })
            .collect();

        Some(EtfSharesSeries {
            status,
            code: code.as_str().into(),
            name,
            in_catalog: catalog_fund.is_some(),
            latest: Some(latest),
            points,
        })
    }

    pub(super) async fn read_folder(&self, dir: &Path) {
        let (days, saved) = load_from_disk(dir).await;
        self.restore(days, saved);
    }

    fn configure(&self, configured: bool, backfill_target_days: u32) {
        let mut store = self.inner.write().expect("ETF 좌수 잠금");
        store.configured = configured;
        store.backfill_target_days = backfill_target_days;
    }

    fn restore(&self, days: BTreeMap<KstDate, HashMap<StockCode, DayRecord>>, saved: StoredSharesState) {
        let mut store = self.inner.write().expect("ETF 좌수 잠금");
        store.days = days;
        store.last_attempt_at = saved.last_attempt_at.map(UnixSeconds);
        store.last_error = saved.last_error;
        store.empty_days = saved
            .empty_days
            .into_iter()
            .filter_map(|text| KstDate::parse_yyyymmdd(&text))
            .collect();
        rebuild_hints(&mut store);
    }

    fn begin_backfill(&self) {
        self.inner.write().expect("ETF 좌수 잠금").backfilling = true;
    }

    fn finish_backfill(&self) {
        self.inner.write().expect("ETF 좌수 잠금").backfilling = false;
        self.finished_backfills.send_modify(|backfills| *backfills += 1);
    }

    pub fn watch_finished_backfills(&self) -> tokio::sync::watch::Receiver<u64> {
        self.finished_backfills.subscribe()
    }

    pub(super) fn has_day(&self, day: KstDate) -> bool {
        self.inner.read().expect("ETF 좌수 잠금").days.contains_key(&day)
    }

    fn is_settled(&self, day: KstDate, today: KstDate) -> bool {
        let later_day_stored = self.inner.read().expect("ETF 좌수 잠금").days.keys().next_back().is_some_and(|latest| *latest > day);
        later_day_stored || today.days_since_epoch() - day.days_since_epoch() > UNPUBLISHED_WAIT_DAYS
    }

    fn is_empty_day(&self, day: KstDate) -> bool {
        self.inner.read().expect("ETF 좌수 잠금").empty_days.contains(&day)
    }

    fn record_day(&self, day: KstDate, rows: HashMap<StockCode, DayRecord>, at: UnixSeconds) -> StoredSharesState {
        let mut store = self.inner.write().expect("ETF 좌수 잠금");
        store.days.insert(day, rows);
        store.empty_days.remove(&day);
        store.last_attempt_at = Some(at);
        store.last_error = None;
        rebuild_hints(&mut store);
        export_state(&store)
    }

    fn record_empty(&self, day: KstDate, mark_permanent: bool, at: UnixSeconds) -> StoredSharesState {
        let mut store = self.inner.write().expect("ETF 좌수 잠금");
        if mark_permanent {
            store.empty_days.insert(day);
        }
        store.last_attempt_at = Some(at);
        store.last_error = None;
        export_state(&store)
    }

    fn record_error(&self, kind: StoredErrorKind, message: String, at: UnixSeconds) -> StoredSharesState {
        let mut store = self.inner.write().expect("ETF 좌수 잠금");
        store.last_attempt_at = Some(at);
        store.last_error = Some(StoredSharesError { kind, message });
        export_state(&store)
    }
}

fn export_state(store: &SharesStore) -> StoredSharesState {
    StoredSharesState {
        schema_version: STATE_SCHEMA_VERSION,
        last_attempt_at: store.last_attempt_at.map(|v| v.0),
        empty_days: store.empty_days.iter().map(|d| d.yyyymmdd()).collect(),
        last_error: store.last_error.clone(),
    }
}

fn status_of(store: &SharesStore) -> EtfSharesStatus {
    let latest_date = store.days.keys().next_back().copied().map(ApiKstDate);
    let first_date = store.days.keys().next().copied().map(ApiKstDate);
    let collected_days = store.days.len() as u32;
    let state = match (&store.last_error, store.configured, store.backfilling, collected_days) {
        (Some(err), _, _, _) => match err.kind {
            StoredErrorKind::AuthFailed => EtfSharesState::AuthFailed,
            StoredErrorKind::RateLimited => EtfSharesState::RateLimited,
            StoredErrorKind::Error => EtfSharesState::Error,
        },
        (None, false, _, 0) => EtfSharesState::NotConfigured,
        (None, _, true, _) => EtfSharesState::Backfilling,
        (None, _, false, _) => EtfSharesState::Ready,
    };
    EtfSharesStatus {
        state,
        configured: store.configured,
        latest_date,
        first_date,
        collected_days,
        backfill_target_days: store.backfill_target_days,
        last_attempt_at: store.last_attempt_at,
        message: store.last_error.as_ref().map(|e| e.message.clone()),
    }
}

fn rebuild_hints(store: &mut SharesStore) {
    store.fund_hints.clear();
    let Some(latest_map) = store.days.values().next_back() else {
        return;
    };
    let codes: Vec<(StockCode, u64)> = latest_map.iter().map(|(&code, row)| (code, row.aum_won)).collect();
    for (code, latest_aum_won) in codes {
        let steps = compute_steps(&store.days, code);
        let net_flow_5d_won = window_net_flow(&steps, 5);
        store.fund_hints.insert(code, FundFlowHint { latest_aum_won, net_flow_5d_won });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(shares: u64, nav: f64, close_price: u64, aum_won: u64) -> DayRecord {
        DayRecord {
            name: "테스트ETF".into(),
            listed_shares: shares,
            aum_won,
            market_cap_won: shares * close_price,
            nav,
            close_price,
            trading_value_won: 1_000_000_000,
        }
    }

    #[test]
    fn split_event_is_detected_and_zeroed_out() {
        let code = StockCode::parse("445290").unwrap();
        let d1 = KstDate::new(2026, 11, 18).unwrap();
        let d2 = KstDate::new(2026, 11, 19).unwrap();
        let d3 = KstDate::new(2026, 11, 20).unwrap();
        let mut days = BTreeMap::new();
        days.insert(d1, HashMap::from([(code, record(1_000_000, 20_000.0, 20_050, 20_000_000_000))]));
        days.insert(d2, HashMap::from([(code, record(2_000_000, 10_100.0, 10_120, 20_200_000_000))]));
        days.insert(d3, HashMap::from([(code, record(2_100_000, 10_200.0, 10_210, 21_420_000_000))]));

        let steps = compute_steps(&days, code);
        assert_eq!(steps.len(), 3);
        assert!(!steps[0].split_adjusted);
        assert!(steps[1].split_adjusted);
        assert_eq!(steps[1].share_delta, 0);
        assert_eq!(steps[1].net_flow_won, 0);
        assert!(!steps[2].split_adjusted);
        assert_eq!(steps[2].share_delta, 100_000);
        assert_eq!(steps[2].net_flow_won, 1_020_000_000);
    }

    #[test]
    fn large_legitimate_creation_is_not_treated_as_split() {
        let prev = record(1_000_000, 20_000.0, 20_000, 20_000_000_000);
        let curr = record(2_000_000, 20_200.0, 20_200, 40_400_000_000);
        assert!(!is_split_event(&prev, &curr));
    }

    #[test]
    fn krx_parser_accepts_short_and_isin_codes_and_strips_commas() {
        let day = KstDate::new(2026, 11, 20).unwrap();
        let body = serde_json::json!({
            "OutBlock_1": [
                {
                    "BAS_DD": "20261120",
                    "ISU_CD": "091160",
                    "ISU_NM": "KODEX 반도체",
                    "TDD_CLSPRC": "44,850",
                    "NAV": "44,800.50",
                    "ACC_TRDVAL": "12,345,678,900",
                    "MKTCAP": "861,120,000,000",
                    "INVSTASST_NETASST_TOTAMT": "860,169,600,000",
                    "LIST_SHRS": "19,200,000"
                },
                {
                    "BAS_DD": "20261120",
                    "ISU_CD": "KR7445290001",
                    "ISU_NM": "KODEX 로봇액티브",
                    "TDD_CLSPRC": "22,300",
                    "NAV": "22,250.00",
                    "ACC_TRDVAL": "5,000,000,000",
                    "MKTCAP": "307,740,000,000",
                    "INVSTASST_NETASST_TOTAMT": "307,050,000,000",
                    "LIST_SHRS": "13,800,000"
                }
            ]
        })
        .to_string();
        let rows = parse_krx_response(body.as_bytes(), day).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].code, "091160");
        assert_eq!(rows[0].listed_shares, 19_200_000);
        assert_eq!(rows[0].aum_won, 860_169_600_000);
        assert_eq!(rows[1].code, "445290");
        assert_eq!(rows[1].listed_shares, 13_800_000);
    }

    #[test]
    fn streak_counts_consecutive_inflows_and_outflows() {
        let code = StockCode::parse("091160").unwrap();
        let mut days = BTreeMap::new();
        for (idx, shares) in [1_000_000u64, 900_000, 1_000_000, 1_100_000, 1_200_000].into_iter().enumerate() {
            let day = KstDate::new(2026, 11, 16 + idx as u8).unwrap();
            days.insert(day, HashMap::from([(code, record(shares, 10_000.0, 10_000, shares * 10_000))]));
        }
        let steps = compute_steps(&days, code);
        assert_eq!(compute_streak(&steps), 3);
    }

    #[test]
    fn series_sliced_window_includes_first_day_net_flow_in_cumulative_sum() {
        let code = StockCode::parse("091160").unwrap();
        let mut days = BTreeMap::new();
        for (idx, shares) in [1_000_000u64, 1_100_000, 1_300_000, 1_250_000, 1_400_000].into_iter().enumerate() {
            let day = KstDate::new(2026, 11, 16 + idx as u8).unwrap();
            days.insert(day, HashMap::from([(code, record(shares, 10_000.0, 10_000, shares * 10_000))]));
        }
        let book = EtfSharesBook::default();
        book.restore(days, StoredSharesState::default());
        let catalog = Catalog::default();

        let sliced = book.series(&catalog, code, 3).unwrap();
        assert_eq!(sliced.points.len(), 3);
        assert_eq!(sliced.points[0].net_flow_won, 2_000_000_000);
        assert_eq!(sliced.points[0].cum_net_flow_won, 2_000_000_000);
        assert_eq!(sliced.points[1].net_flow_won, -500_000_000);
        assert_eq!(sliced.points[1].cum_net_flow_won, 1_500_000_000);
        assert_eq!(sliced.points[2].net_flow_won, 1_500_000_000);
        assert_eq!(sliced.points[2].cum_net_flow_won, 3_000_000_000);

        let full = book.series(&catalog, code, 10).unwrap();
        assert_eq!(full.points.len(), 5);
        assert_eq!(full.points[0].net_flow_won, 0);
        assert_eq!(full.points[0].cum_net_flow_won, 0);
        assert_eq!(full.points[4].cum_net_flow_won, 4_000_000_000);
    }
}
