use std::collections::HashMap;
use std::sync::Arc;

use domain::{KstDate, StockCode};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use ts_rs::TS;

use super::catalog::Catalog;
use super::shares::EtfSharesStatus;
use super::{EtfHost, stock_name};
use crate::api;

const RIVER_DAYS: usize = 100;
const TRADED_DAYS: usize = 20;
const WON_PER_MILLION: u64 = 1_000_000;
const FLOW_STEP_WON: i64 = 100_000;
const HOLDINGS_PER_FUND: usize = 40;
const SMALLEST_DAY_WON: u64 = 5_000_000;
const FULL_WEIGHT_BPS: f64 = 10_000.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfRiverHolding {
    pub stock: u32,
    pub weight_bps: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfRiverStock {
    pub code: String,
    pub name: String,
    #[ts(type = "number | null")]
    pub usual_traded_won: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfRiverFund {
    pub code: String,
    pub name: String,
    pub in_catalog: bool,
    #[ts(type = "Array<number>")]
    pub daily_won: Vec<i64>,
    pub holdings: Vec<EtfRiverHolding>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfRiver {
    pub status: EtfSharesStatus,
    pub list_ready: bool,
    pub dates: Vec<api::KstDate>,
    pub funds: Vec<EtfRiverFund>,
    pub stocks: Vec<EtfRiverStock>,
}

#[derive(Clone, Default)]
struct Streams {
    dates: Vec<api::KstDate>,
    funds: Vec<EtfRiverFund>,
    stocks: Vec<EtfRiverStock>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    catalog: u64,
    latest_day: Option<KstDate>,
    collected_days: u32,
    last_close: Option<KstDate>,
}

#[derive(Default)]
pub(super) struct RiverCache {
    entry: Mutex<Option<(Stamp, Arc<Streams>)>>,
}

impl RiverCache {
    async fn get<H: EtfHost>(&self, st: &H) -> Arc<Streams> {
        let mut entry = self.entry.lock().await;
        let last_close = st.etf_screener().recent_trading_days(1).await.ok().and_then(|days| days.last().copied());
        let (revision, catalog) = st.etf().versioned_catalog();
        let shares = st.etf().shares();
        let stamp = Stamp { catalog: revision, latest_day: shares.latest_day(), collected_days: shares.status().collected_days, last_close };
        if let Some((known, streams)) = entry.as_ref()
            && *known == stamp
        {
            return streams.clone();
        }
        let (streams, complete) = streams_of(st, &catalog).await;
        let streams = Arc::new(streams);
        *entry = complete.then(|| (stamp, streams.clone()));
        streams
    }
}

pub(super) async fn river<H: EtfHost>(st: &H, cache: &RiverCache) -> EtfRiver {
    let list_ready = st.etf().lists_every_fund();
    let streams = if list_ready { cache.get(st).await } else { Arc::default() };
    let Streams { dates, funds, stocks } = Arc::unwrap_or_clone(streams);
    EtfRiver { status: st.etf().shares().status(), list_ready, dates, funds, stocks }
}

async fn streams_of<H: EtfHost>(st: &H, catalog: &Catalog) -> (Streams, bool) {
    let flows = st.etf().shares().daily_fund_flows(RIVER_DAYS);
    let mut codes: Vec<StockCode> = Vec::new();
    let mut places: HashMap<StockCode, u32> = HashMap::new();
    let funds = flows
        .funds
        .into_iter()
        .filter(|fund| fund.daily_won.iter().any(|won| won.unsigned_abs() >= SMALLEST_DAY_WON))
        .map(|flow| {
            let listed = catalog.fund(flow.code);
            let mut heaviest: Vec<_> = listed.map(|fund| fund.holdings.iter().filter(|holding| holding.weight_bps > 0).collect()).unwrap_or_default();
            heaviest.sort_by(|a, b| b.weight_bps.cmp(&a.weight_bps).then_with(|| a.code.cmp(&b.code)));
            heaviest.truncate(HOLDINGS_PER_FUND);
            let holdings = heaviest
                .into_iter()
                .map(|holding| EtfRiverHolding {
                    stock: *places.entry(holding.code).or_insert_with(|| {
                        codes.push(holding.code);
                        codes.len() as u32 - 1
                    }),
                    weight_bps: holding.weight_bps,
                })
                .collect();
            EtfRiverFund { code: flow.code.as_str().into(), name: listed.map_or(flow.name, |fund| fund.name.clone()), in_catalog: listed.is_some(), daily_won: flow.daily_won.into_iter().map(to_flow_step).collect(), holdings }
        })
        .collect();
    let (traded, complete) = match st.etf_screener().average_traded(codes.clone(), TRADED_DAYS).await {
        Ok(traded) => (traded, true),
        Err(error) => {
            tracing::warn!(%error, "ETF 자금과 견줄 거래대금을 읽지 못했습니다");
            (HashMap::new(), false)
        }
    };
    let stocks = codes
        .into_iter()
        .map(|code| EtfRiverStock {
            code: code.as_str().into(),
            name: stock_name(st, catalog, code).unwrap_or_else(|| code.as_str().into()),
            usual_traded_won: traded.get(&code).map(|traded| traded.0 * WON_PER_MILLION).filter(|won| *won > 0),
        })
        .collect();
    (Streams { dates: flows.dates.into_iter().map(api::KstDate).collect(), funds, stocks }, complete)
}

fn to_flow_step(won: i64) -> i64 {
    (won as f64 / FLOW_STEP_WON as f64).round() as i64 * FLOW_STEP_WON
}

pub(super) fn flow_into<H: EtfHost>(st: &H, stock: StockCode, window: u32) -> Option<i64> {
    let catalog = st.etf().catalog();
    let holders = catalog.holders(stock);
    let won_by_fund = st.etf().shares().fund_flows(holders.iter().map(|(fund, _)| fund.code), window);
    (!won_by_fund.is_empty()).then(|| holders.iter().filter_map(|(fund, weight_bps)| Some(*won_by_fund.get(&fund.code)? as f64 * f64::from(*weight_bps) / FULL_WEIGHT_BPS)).sum::<f64>().round() as i64)
}
