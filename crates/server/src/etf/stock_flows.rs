use std::collections::HashMap;

use domain::StockCode;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::catalog::Catalog;
use super::{EtfHost, stock_name};
use crate::api;
use crate::http::ApiFailure;

const SHOWN_STOCKS: usize = 12;
const SHOWN_FUNDS: usize = 4;
const FULL_WEIGHT_BPS: f64 = 10_000.0;
const WON_PER_MILLION: u64 = 1_000_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockFlowFund {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub flow_won: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockFlowRow {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub flow_won: i64,
    #[ts(type = "number | null")]
    pub traded_won: Option<u64>,
    pub funds: Vec<EtfStockFlowFund>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockFlows {
    pub window: u32,
    pub from_date: Option<api::KstDate>,
    pub to_date: Option<api::KstDate>,
    pub fund_count: u32,
    pub inflows: Vec<EtfStockFlowRow>,
    pub outflows: Vec<EtfStockFlowRow>,
}

pub(super) fn parse_window(query: &HashMap<String, String>) -> Result<u32, ApiFailure> {
    match query.get("window").map(String::as_str) {
        Some("1") => Ok(1),
        None | Some("5") => Ok(5),
        Some("20") => Ok(20),
        Some(_) => Err(ApiFailure::bad_request("window는 1, 5, 20 중 하나여야 합니다")),
    }
}

#[derive(Default)]
struct Touched {
    won: f64,
    by_fund: Vec<(StockCode, f64)>,
}

fn touched_stocks(catalog: &Catalog, won_by_fund: &HashMap<StockCode, i64>) -> HashMap<StockCode, Touched> {
    let mut stocks: HashMap<StockCode, Touched> = HashMap::new();
    for fund in catalog.funds() {
        let Some(&fund_won) = won_by_fund.get(&fund.code).filter(|won| **won != 0) else { continue };
        for holding in &fund.holdings {
            let won = fund_won as f64 * f64::from(holding.weight_bps) / FULL_WEIGHT_BPS;
            let stock = stocks.entry(holding.code).or_default();
            stock.won += won;
            stock.by_fund.push((fund.code, won));
        }
    }
    stocks
}

pub(super) fn flow_into<H: EtfHost>(st: &H, catalog: &Catalog, stock: StockCode, window: u32) -> Option<i64> {
    let holders = catalog.holders(stock);
    let flows = st.etf().shares().fund_flows(holders.iter().map(|(fund, _)| fund.code), window);
    (!flows.won_by_fund.is_empty()).then(|| holders.iter().filter_map(|(fund, weight_bps)| Some(*flows.won_by_fund.get(&fund.code)? as f64 * f64::from(*weight_bps) / FULL_WEIGHT_BPS)).sum::<f64>().round() as i64)
}

fn row_of<H: EtfHost>(st: &H, catalog: &Catalog, code: StockCode, mut touched: Touched) -> EtfStockFlowRow {
    touched.by_fund.sort_by(|a, b| b.1.abs().total_cmp(&a.1.abs()).then_with(|| a.0.cmp(&b.0)));
    let funds = touched.by_fund.iter().take(SHOWN_FUNDS).map(|(fund, won)| EtfStockFlowFund { code: fund.as_str().into(), name: catalog.fund(*fund).map(|f| f.name.clone()).unwrap_or_default(), flow_won: won.round() as i64 }).collect();
    EtfStockFlowRow { code: code.as_str().into(), name: stock_name(st, catalog, code).unwrap_or_else(|| code.as_str().into()), flow_won: touched.won.round() as i64, traded_won: None, funds }
}

pub(super) async fn stock_flows<H: EtfHost>(st: &H, window: u32) -> EtfStockFlows {
    let catalog = st.etf().catalog();
    let flows = st.etf().shares().fund_flows(catalog.funds().iter().map(|fund| fund.code), window);
    let mut stocks: Vec<(StockCode, Touched)> = touched_stocks(&catalog, &flows.won_by_fund).into_iter().collect();
    stocks.sort_by(|a, b| b.1.won.total_cmp(&a.1.won).then_with(|| a.0.cmp(&b.0)));
    let losing_from = stocks.partition_point(|(_, touched)| touched.won >= 0.0);
    let mut outflows: Vec<EtfStockFlowRow> = stocks.split_off(losing_from).into_iter().rev().take(SHOWN_STOCKS).map(|(code, touched)| row_of(st, &catalog, code, touched)).collect();
    let mut inflows: Vec<EtfStockFlowRow> = stocks.into_iter().filter(|(_, touched)| touched.won > 0.0).take(SHOWN_STOCKS).map(|(code, touched)| row_of(st, &catalog, code, touched)).collect();
    if window == 1
        && let Some(day) = flows.to_date
    {
        for row in inflows.iter_mut().chain(&mut outflows) {
            let Ok(code) = StockCode::parse(&row.code) else { continue };
            match st.etf_screener().day_bars_between(code, day, day).await {
                Ok(bars) => row.traded_won = bars.last().map(|bar| bar.traded.0 * WON_PER_MILLION),
                Err(error) => {
                    tracing::warn!(%error, "ETF 자금과 견줄 거래대금을 읽지 못했습니다");
                    break;
                }
            }
        }
    }
    EtfStockFlows { window, from_date: flows.from_date.map(api::KstDate), to_date: flows.to_date.map(api::KstDate), fund_count: flows.won_by_fund.len() as u32, inflows, outflows }
}
