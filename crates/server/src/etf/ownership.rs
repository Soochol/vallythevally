use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use domain::{KstDate, StockCode};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use ts_rs::TS;

use super::accumulation::{FundSnapshot, discover_days_detailed, read_watched_snapshot};
use super::collect::pdf_dir;
use super::history::compare;
use super::shares::FundDay;
use super::{EtfChangeKind, EtfHost, EtfStyle};
use crate::api;
use crate::http::ApiFailure;

const COMPARED_TRADING_DAYS: usize = 20;
const CLOSE_DAYS: usize = 40;
const MAX_MISSED_DAYS: usize = 5;
const FULL_WEIGHT_BPS: f64 = 10_000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfOwnershipCause {
    Investors,
    Managers,
    IndexChange,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfOwnership {
    pub since: api::KstDate,
    pub as_of: api::KstDate,
    pub held_pct: f64,
    pub change_points: f64,
    pub cause: Option<EtfOwnershipCause>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockOwnership {
    pub code: String,
    pub ownership: Option<EtfOwnership>,
}

type Owned = HashMap<StockCode, EtfOwnership>;
type Stamp = (u64, Option<KstDate>, Option<KstDate>);
type StockCaps = HashMap<StockCode, HashMap<KstDate, f64>>;

#[derive(Default)]
pub(super) struct OwnershipCache {
    entry: Mutex<Option<(Stamp, Arc<Owned>)>>,
}

struct ComparedFund {
    code: StockCode,
    managed: bool,
    days: Vec<Option<FundDay>>,
}

#[derive(Default)]
struct Tally {
    first_pct: f64,
    last_pct: f64,
    investors: f64,
    managers: f64,
    index_change: f64,
}

impl Tally {
    fn cause(&self) -> Option<EtfOwnershipCause> {
        let direction = (self.last_pct - self.first_pct).signum();
        [(EtfOwnershipCause::Investors, self.investors), (EtfOwnershipCause::Managers, self.managers), (EtfOwnershipCause::IndexChange, self.index_change)]
            .into_iter()
            .map(|(cause, points)| (cause, points * direction))
            .filter(|(_, points)| *points > 0.0)
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(cause, _)| cause)
    }
}

fn pct_of(won: f64, stock: StockCode, day: KstDate, caps: &StockCaps) -> Option<f64> {
    caps.get(&stock)?.get(&day).map(|cap| won / cap * 100.0)
}

fn weights_of(snapshot: &FundSnapshot) -> impl Iterator<Item = (StockCode, f64)> + '_ {
    snapshot.weights.iter().filter_map(|(code, bps)| Some((StockCode::parse(code).ok()?, f64::from(*bps) / FULL_WEIGHT_BPS)))
}

fn traded_won(before: &FundSnapshot, now: &FundSnapshot, fund_cap: f64) -> Vec<(StockCode, f64)> {
    let comparison = compare(&before.holdings, &now.holdings);
    let weight = |snapshot: &FundSnapshot, code: &str| snapshot.weights.get(code).map(|bps| f64::from(*bps) / FULL_WEIGHT_BPS);
    comparison
        .rows
        .iter()
        .filter_map(|row| {
            let won = match row.kind {
                EtfChangeKind::Unchanged => return None,
                EtfChangeKind::Added => fund_cap * weight(now, &row.code)?,
                EtfChangeKind::Removed => -fund_cap * weight(before, &row.code)?,
                EtfChangeKind::Increased | EtfChangeKind::Decreased => {
                    let (was, is) = (row.before_quantity? * comparison.common_scale?, row.after_quantity?);
                    fund_cap * weight(now, &row.code)? * (is - was) / is
                }
            };
            Some((StockCode::parse(&row.code).ok()?, won))
        })
        .collect()
}

fn add_fund(tallies: &mut HashMap<StockCode, Tally>, fund: &ComparedFund, snapshots: Vec<Option<FundSnapshot>>, days: &[KstDate], caps: &StockCaps) {
    let missed = fund.days.iter().zip(&snapshots).filter(|(day, snapshot)| day.is_some() && snapshot.is_none()).count();
    if missed > MAX_MISSED_DAYS {
        return;
    }
    let mut before: Option<FundSnapshot> = None;
    for (at, (&day, snapshot)) in days.iter().zip(snapshots).enumerate() {
        let changed = snapshot.is_some();
        let Some(now) = snapshot.or_else(|| before.clone()) else { continue };
        if let Some(fund_day) = fund.days[at] {
            let fund_cap = fund_day.market_cap_won as f64;
            for (stock, weight) in weights_of(&now) {
                let Some(held) = pct_of(fund_cap * weight, stock, day, caps) else { continue };
                let tally = tallies.entry(stock).or_default();
                if at == 0 {
                    tally.first_pct += held;
                } else {
                    tally.investors += pct_of(fund_day.net_flow_won as f64 * weight, stock, day, caps).unwrap_or(0.0);
                }
                if at + 1 == days.len() {
                    tally.last_pct += held;
                }
            }
            if let Some(was) = before.as_ref().filter(|_| changed) {
                for (stock, won) in traded_won(was, &now, fund_cap) {
                    let Some(points) = pct_of(won, stock, day, caps) else { continue };
                    let tally = tallies.entry(stock).or_default();
                    if fund.managed {
                        tally.managers += points;
                    } else {
                        tally.index_change += points;
                    }
                }
            }
        }
        before = Some(now);
    }
}

fn owned(dir: &Path, funds: &[ComparedFund], days: &[KstDate], caps: &StockCaps) -> Owned {
    let (Some(&since), Some(&as_of)) = (days.first(), days.last()) else {
        return Owned::new();
    };
    let mut tallies = HashMap::new();
    for fund in funds {
        let file_name = format!("{}.json", fund.code.as_str());
        let snapshots = days.iter().map(|&day| read_watched_snapshot(pdf_dir(dir, day).join(&file_name), fund.code, day, &mut Vec::new())).collect();
        add_fund(&mut tallies, fund, snapshots, days, caps);
    }
    tallies
        .into_iter()
        .filter(|(stock, _)| caps.get(stock).is_some_and(|cap| cap.contains_key(&since) && cap.contains_key(&as_of)))
        .map(|(stock, tally)| (stock, EtfOwnership { since: api::KstDate(since), as_of: api::KstDate(as_of), held_pct: tally.last_pct, change_points: tally.last_pct - tally.first_pct, cause: tally.cause() }))
        .collect()
}

async fn stock_caps<H: EtfHost>(st: &H, codes: Vec<StockCode>) -> Result<StockCaps, ApiFailure> {
    let screener = st.etf_screener();
    let (listed, recent) = match (screener.listed_meta().await, screener.recent_dated_closes(codes, CLOSE_DAYS).await) {
        (Ok(listed), Ok(recent)) => (listed, recent),
        (Err(error), _) | (_, Err(error)) => {
            tracing::warn!(%error, "ETF가 쥔 몫을 셈할 주식 수와 일봉을 읽지 못했습니다");
            return Err(ApiFailure::new(api::ApiErrorCode::Internal, "일봉을 읽지 못했습니다"));
        }
    };
    let shares: HashMap<StockCode, f64> = listed.into_iter().filter_map(|stock| Some((stock.code, stock.listed_shares?.get() as f64))).collect();
    Ok(recent
        .closes
        .into_iter()
        .filter_map(|(code, bars)| {
            let count = *shares.get(&code)?;
            Some((code, bars.into_iter().map(|(day, price)| (day, price.to_f64() * count)).filter(|(_, cap)| *cap > 0.0).collect()))
        })
        .collect())
}

impl OwnershipCache {
    async fn get<H: EtfHost>(&self, st: &H) -> Result<Arc<Owned>, ApiFailure> {
        let Some(dir) = st.etf().pdf_dir().map(PathBuf::from) else {
            return Ok(Arc::default());
        };
        let mut entry = self.entry.lock().await;
        let last_close = st.etf_screener().recent_trading_days(1).await.ok().and_then(|days| days.last().copied());
        let (revision, catalog) = st.etf().versioned_catalog();
        let stamp = (revision, st.etf().shares().latest_day(), last_close);
        if let Some((known, owned)) = entry.as_ref()
            && *known == stamp
        {
            return Ok(owned.clone());
        }
        let caps = stock_caps(st, catalog.stock_codes()).await?;
        let shares = st.etf().shares();
        let found = {
            let dir = dir.clone();
            tokio::task::spawn_blocking(move || discover_days_detailed(&dir).days).await
        };
        let known_days: Vec<KstDate> = found.unwrap_or_default().into_iter().filter(|day| shares.has_day(*day) && last_close.is_some_and(|last| *day <= last)).collect();
        let days = known_days[known_days.len().saturating_sub(COMPARED_TRADING_DAYS + 1)..].to_vec();
        let mut fund_days = shares.fund_days(&days);
        let funds: Vec<ComparedFund> = catalog
            .funds()
            .iter()
            .filter_map(|fund| Some(ComparedFund { code: fund.code, managed: fund.style == EtfStyle::Active && fund.picks_stocks(), days: fund_days.remove(&fund.code)? }))
            .collect();
        match tokio::task::spawn_blocking(move || Arc::new(owned(&dir, &funds, &days, &caps))).await {
            Ok(owned) => {
                *entry = Some((stamp, owned.clone()));
                Ok(owned)
            }
            Err(error) => {
                tracing::warn!(%error, "ETF가 쥔 몫을 셈하지 못했습니다");
                Ok(Arc::default())
            }
        }
    }
}

pub(super) async fn stock_ownership<H: EtfHost>(st: &H, cache: &OwnershipCache, stock: StockCode) -> Result<EtfStockOwnership, ApiFailure> {
    let owned = cache.get(st).await?;
    Ok(EtfStockOwnership { code: stock.as_str().into(), ownership: owned.get(&stock).cloned() })
}

#[cfg(test)]
mod tests {
    use super::super::history::Held;
    use super::*;

    fn stock(code: &str) -> StockCode {
        StockCode::parse(code).unwrap()
    }

    fn days() -> [KstDate; 2] {
        [KstDate::new(2026, 11, 17).unwrap(), KstDate::new(2026, 11, 18).unwrap()]
    }

    fn snapshot(rows: &[(&str, f64, u32)]) -> FundSnapshot {
        FundSnapshot {
            holdings: rows.iter().map(|(code, quantity, _)| Held { code: (*code).into(), name: (*code).into(), quantity: *quantity }).collect(),
            weights: rows.iter().map(|(code, _, bps)| ((*code).to_owned(), *bps)).collect(),
        }
    }

    fn fund(managed: bool, caps_and_flows: [(u64, i64); 2]) -> ComparedFund {
        ComparedFund { code: stock("444200"), managed, days: caps_and_flows.map(|(market_cap_won, net_flow_won)| Some(FundDay { market_cap_won, net_flow_won })).to_vec() }
    }

    fn caps() -> StockCaps {
        ["000001", "000002", "000003"].map(|code| (stock(code), days().map(|day| (day, 10_000.0)).into())).into()
    }

    fn tally_of(fund: ComparedFund, before: FundSnapshot, after: FundSnapshot) -> Tally {
        let mut tallies = HashMap::new();
        add_fund(&mut tallies, &fund, vec![Some(before), Some(after)], &days(), &caps());
        tallies.remove(&stock("000001")).unwrap()
    }

    #[test]
    fn new_money_raises_the_share_without_any_change_in_weights() {
        let held = || snapshot(&[("000001", 10.0, 5_000), ("000002", 10.0, 5_000)]);
        let tally = tally_of(fund(true, [(1_000, 0), (1_200, 200)]), held(), held());
        assert_eq!((tally.first_pct, tally.last_pct), (5.0, 6.0));
        assert_eq!(tally.investors, 1.0);
        assert_eq!(tally.cause(), Some(EtfOwnershipCause::Investors));
    }

    #[test]
    fn a_bigger_position_is_the_managers_doing_only_in_funds_that_pick_stocks() {
        let before = || snapshot(&[("000001", 10.0, 2_000), ("000002", 100.0, 4_000), ("000003", 100.0, 4_000)]);
        let after = || snapshot(&[("000001", 20.0, 4_000), ("000002", 100.0, 3_000), ("000003", 100.0, 3_000)]);
        let picked = tally_of(fund(true, [(1_000, 0), (1_000, 0)]), before(), after());
        assert_eq!((picked.managers, picked.index_change), (2.0, 0.0));
        assert_eq!(picked.cause(), Some(EtfOwnershipCause::Managers));
        let followed = tally_of(fund(false, [(1_000, 0), (1_000, 0)]), before(), after());
        assert_eq!(followed.cause(), Some(EtfOwnershipCause::IndexChange));
    }

    #[test]
    fn a_cause_never_points_the_other_way_from_the_change() {
        let tally = Tally { first_pct: 5.0, last_pct: 4.0, investors: 0.5, managers: 0.0, index_change: 0.0 };
        assert_eq!(tally.cause(), None);
    }
}
