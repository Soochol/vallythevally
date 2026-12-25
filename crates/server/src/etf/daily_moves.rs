use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use domain::{KstDate, Price, StockCode};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use ts_rs::TS;

use super::accumulation::{FundSnapshot, discover_days, hash_day_dir, read_stored_snapshot};
use super::collect::pdf_dir;
use super::history::compare;
use super::{EtfChangeKind, EtfHost, EtfStyle, stock_name};
use crate::api;
use crate::http::ApiFailure;

const MAX_COMPARED_DAYS: usize = 60;
const NEWS_DAYS: usize = 20;
const MAX_MISSED_DAYS: usize = 5;
const MAX_NEWS_CODES: usize = 100;
const SHOWN_EXAMPLES: usize = 5;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMoveExample {
    pub code: String,
    pub name: String,
    pub change_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMoveOutcome {
    pub count: u32,
    pub average_pct: f64,
    pub examples: Vec<EtfMoveExample>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMoveScore {
    pub fund_code: String,
    pub fund_name: String,
    pub bought: Option<EtfMoveOutcome>,
    pub sold: Option<EtfMoveOutcome>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMoveScores {
    pub horizon_days: u32,
    pub first_day: Option<api::KstDate>,
    pub last_day: Option<api::KstDate>,
    pub measured_days: u32,
    pub compared_days: u32,
    pub rows: Vec<EtfMoveScore>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockNewsItem {
    pub day: api::KstDate,
    pub code: String,
    pub name: String,
    pub added_funds: Vec<String>,
    pub removed_funds: Vec<String>,
    pub buying_etf_count: u32,
    pub selling_etf_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockNews {
    pub latest_day: Option<api::KstDate>,
    pub items: Vec<EtfStockNewsItem>,
}

struct FundMove {
    fund: usize,
    stock: StockCode,
    stock_name: String,
    kind: EtfChangeKind,
}

impl FundMove {
    fn is_buy(&self) -> bool {
        matches!(self.kind, EtfChangeKind::Added | EtfChangeKind::Increased)
    }
}

struct DayMoves {
    day: KstDate,
    moves: Vec<FundMove>,
}

struct TrackedFund {
    code: StockCode,
    name: String,
}

#[derive(Default)]
struct DailyMoves {
    funds: Vec<TrackedFund>,
    days: Vec<DayMoves>,
}

#[derive(Default)]
pub(super) struct DailyMovesCache {
    entry: Mutex<Option<(u64, Arc<DailyMoves>)>>,
}

pub(super) fn parse_horizon(query: &HashMap<String, String>) -> Result<u32, ApiFailure> {
    match query.get("horizon").map(String::as_str) {
        None | Some("1") => Ok(1),
        Some("5") => Ok(5),
        Some("20") => Ok(20),
        Some(_) => Err(ApiFailure::bad_request("horizon은 1, 5, 20 중 하나여야 합니다")),
    }
}

pub(super) fn parse_codes(query: &HashMap<String, String>) -> Result<HashSet<StockCode>, ApiFailure> {
    let text = query.get("codes").map_or("", String::as_str);
    let codes = text.split(',').filter(|code| !code.is_empty()).map(StockCode::parse).collect::<Result<HashSet<_>, _>>().map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    if codes.is_empty() || codes.len() > MAX_NEWS_CODES {
        return Err(ApiFailure::bad_request(format!("codes에는 종목 코드를 1~{MAX_NEWS_CODES}개 넣어야 합니다")));
    }
    Ok(codes)
}

fn stamp_of(dir: &Path, days: &[KstDate], catalog_revision: u64) -> u64 {
    let mut hasher = DefaultHasher::new();
    catalog_revision.hash(&mut hasher);
    for day in days {
        day.days_since_epoch().hash(&mut hasher);
        hash_day_dir(&pdf_dir(dir, *day), &mut hasher);
    }
    hasher.finish()
}

fn compared_days(dir: &Path) -> Vec<KstDate> {
    let mut days = discover_days(dir);
    days.drain(..days.len().saturating_sub(MAX_COMPARED_DAYS + 1));
    days
}

fn load_moves(dir: &Path, days: &[KstDate], funds: Vec<TrackedFund>) -> DailyMoves {
    let mut by_day: Vec<DayMoves> = days.iter().skip(1).map(|day| DayMoves { day: *day, moves: Vec::new() }).collect();
    for (index, fund) in funds.iter().enumerate() {
        let file_name = format!("{}.json", fund.code.as_str());
        let mut before: Option<(usize, FundSnapshot)> = None;
        for (at, &day) in days.iter().enumerate() {
            let Some(now) = read_stored_snapshot(&pdf_dir(dir, day).join(&file_name), fund.code, day) else { continue };
            if let Some((was_at, was)) = &before
                && at - was_at <= MAX_MISSED_DAYS + 1
            {
                let changed = compare(&was.holdings, &now.holdings).rows.into_iter().filter(|row| row.kind != EtfChangeKind::Unchanged);
                by_day[at - 1].moves.extend(changed.filter_map(|row| Some(FundMove { fund: index, stock: StockCode::parse(&row.code).ok()?, stock_name: row.name, kind: row.kind })));
            }
            before = Some((at, now));
        }
    }
    DailyMoves { funds, days: by_day }
}

impl DailyMovesCache {
    async fn get<H: EtfHost>(&self, st: &H) -> Arc<DailyMoves> {
        let Some(dir) = st.etf().pdf_dir().map(PathBuf::from) else {
            return Arc::default();
        };
        let mut entry = self.entry.lock().await;
        let catalog_revision = st.etf().revision();
        let funds = st.etf().catalog().funds().iter().filter(|fund| fund.style == EtfStyle::Active).map(|fund| TrackedFund { code: fund.code, name: fund.name.clone() }).collect();
        let known = entry.clone();
        let loaded = tokio::task::spawn_blocking(move || {
            let days = compared_days(&dir);
            let stamp = stamp_of(&dir, &days, catalog_revision);
            match known {
                Some((known_stamp, moves)) if known_stamp == stamp => (stamp, moves),
                _ => (stamp, Arc::new(load_moves(&dir, &days, funds))),
            }
        })
        .await;
        match loaded {
            Ok((stamp, moves)) => {
                *entry = Some((stamp, moves.clone()));
                moves
            }
            Err(error) => {
                tracing::warn!(%error, "ETF 날짜별 구성 변화를 셈하지 못했습니다");
                Arc::default()
            }
        }
    }
}

type ClosesNewestFirst = HashMap<StockCode, Vec<(KstDate, Price)>>;

fn change_after(closes: &ClosesNewestFirst, stock: StockCode, day: KstDate, horizon: usize) -> Option<f64> {
    let bars = closes.get(&stock)?;
    let at = bars.iter().position(|(bar_day, _)| *bar_day == day)?;
    let before = bars[at].1.centi() as f64;
    let after = bars[at.checked_sub(horizon)?].1.centi() as f64;
    (before > 0.0).then(|| (after / before - 1.0) * 100.0)
}

fn outcome_of(mut examples: Vec<EtfMoveExample>) -> Option<EtfMoveOutcome> {
    if examples.is_empty() {
        return None;
    }
    let count = examples.len();
    let average_pct = examples.iter().map(|example| example.change_pct).sum::<f64>() / count as f64;
    examples.sort_by(|a, b| b.change_pct.abs().total_cmp(&a.change_pct.abs()).then_with(|| a.code.cmp(&b.code)));
    examples.truncate(SHOWN_EXAMPLES);
    Some(EtfMoveOutcome { count: count as u32, average_pct, examples })
}

fn score(moves: &DailyMoves, closes: &ClosesNewestFirst, horizon: u32) -> EtfMoveScores {
    let mut bought: Vec<Vec<EtfMoveExample>> = moves.funds.iter().map(|_| Vec::new()).collect();
    let mut sold: Vec<Vec<EtfMoveExample>> = moves.funds.iter().map(|_| Vec::new()).collect();
    let mut measured: Vec<KstDate> = Vec::new();
    for day in &moves.days {
        for fund_move in &day.moves {
            let Some(change_pct) = change_after(closes, fund_move.stock, day.day, horizon as usize) else { continue };
            if measured.last() != Some(&day.day) {
                measured.push(day.day);
            }
            let side = if fund_move.is_buy() { &mut bought } else { &mut sold };
            side[fund_move.fund].push(EtfMoveExample { code: fund_move.stock.as_str().into(), name: fund_move.stock_name.clone(), change_pct });
        }
    }
    let rows = moves
        .funds
        .iter()
        .zip(bought.into_iter().zip(sold))
        .map(|(fund, (bought, sold))| EtfMoveScore { fund_code: fund.code.as_str().into(), fund_name: fund.name.clone(), bought: outcome_of(bought), sold: outcome_of(sold) })
        .filter(|row| row.bought.is_some() || row.sold.is_some())
        .collect();
    EtfMoveScores {
        horizon_days: horizon,
        first_day: measured.first().copied().map(api::KstDate),
        last_day: measured.last().copied().map(api::KstDate),
        measured_days: measured.len() as u32,
        compared_days: moves.days.len() as u32,
        rows,
    }
}

fn news(moves: &DailyMoves, codes: &HashSet<StockCode>, since: Option<KstDate>) -> EtfStockNews {
    let latest_day = moves.days.last().map(|day| api::KstDate(day.day));
    let Some(since) = since else {
        return EtfStockNews { latest_day, items: Vec::new() };
    };
    let mut items = Vec::new();
    for day in moves.days.iter().rev().take(NEWS_DAYS).filter(|day| day.day > since) {
        let mut found: HashMap<StockCode, EtfStockNewsItem> = HashMap::new();
        for fund_move in day.moves.iter().filter(|fund_move| codes.contains(&fund_move.stock)) {
            let item = found.entry(fund_move.stock).or_insert_with(|| EtfStockNewsItem {
                day: api::KstDate(day.day),
                code: fund_move.stock.as_str().into(),
                name: fund_move.stock_name.clone(),
                added_funds: Vec::new(),
                removed_funds: Vec::new(),
                buying_etf_count: 0,
                selling_etf_count: 0,
            });
            let fund_name = || moves.funds[fund_move.fund].name.clone();
            match fund_move.kind {
                EtfChangeKind::Added => item.added_funds.push(fund_name()),
                EtfChangeKind::Removed => item.removed_funds.push(fund_name()),
                EtfChangeKind::Increased | EtfChangeKind::Decreased | EtfChangeKind::Unchanged => {}
            }
            if fund_move.is_buy() {
                item.buying_etf_count += 1;
            } else {
                item.selling_etf_count += 1;
            }
        }
        let mut day_items: Vec<EtfStockNewsItem> = found.into_values().collect();
        day_items.sort_by(|a, b| a.code.cmp(&b.code));
        items.extend(day_items);
    }
    EtfStockNews { latest_day, items }
}

pub(super) async fn scores<H: EtfHost>(st: &H, cache: &DailyMovesCache, horizon: u32) -> Result<EtfMoveScores, ApiFailure> {
    let moves = cache.get(st).await;
    let stocks: HashSet<StockCode> = moves.days.iter().flat_map(|day| &day.moves).map(|fund_move| fund_move.stock).collect();
    let closes = st
        .etf_screener()
        .recent_dated_closes(stocks.into_iter().collect(), MAX_COMPARED_DAYS * 2)
        .await
        .map_err(|error| {
            tracing::warn!(%error, "ETF가 담은 뒤 등락을 일봉 저장소에서 읽지 못했습니다");
            ApiFailure::new(api::ApiErrorCode::Internal, "일봉을 읽지 못했습니다")
        })?;
    let mut scored = score(&moves, &closes.closes, horizon);
    let catalog = st.etf().catalog();
    for example in scored.rows.iter_mut().flat_map(|row| [&mut row.bought, &mut row.sold]).flatten().flat_map(|outcome| &mut outcome.examples) {
        if let Some(name) = StockCode::parse(&example.code).ok().and_then(|code| stock_name(st, &catalog, code)) {
            example.name = name;
        }
    }
    Ok(scored)
}

pub(super) async fn stock_news<H: EtfHost>(st: &H, cache: &DailyMovesCache, codes: &HashSet<StockCode>, since: Option<KstDate>) -> EtfStockNews {
    let mut found = news(&*cache.get(st).await, codes, since);
    let catalog = st.etf().catalog();
    for item in &mut found.items {
        if let Some(name) = StockCode::parse(&item.code).ok().and_then(|code| stock_name(st, &catalog, code)) {
            item.name = name;
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(number: u8) -> KstDate {
        KstDate::new(2026, 11, number).unwrap()
    }

    fn stock(code: &str) -> StockCode {
        StockCode::parse(code).unwrap()
    }

    fn fund_move(code: &str, kind: EtfChangeKind) -> FundMove {
        FundMove { fund: 0, stock: stock(code), stock_name: code.into(), kind }
    }

    fn one_fund(days: Vec<DayMoves>) -> DailyMoves {
        DailyMoves { funds: vec![TrackedFund { code: stock("444200"), name: "시험액티브".into() }], days }
    }

    fn closes(code: &str, won: &[(u8, u64)]) -> (StockCode, Vec<(KstDate, Price)>) {
        (stock(code), won.iter().rev().map(|(number, price)| (day(*number), Price::from_centi(price * 100).unwrap())).collect())
    }

    #[test]
    fn scores_measure_only_moves_whose_horizon_has_passed() {
        let moves = one_fund(vec![
            DayMoves { day: day(17), moves: vec![fund_move("000001", EtfChangeKind::Added), fund_move("000002", EtfChangeKind::Removed)] },
            DayMoves { day: day(18), moves: vec![fund_move("000001", EtfChangeKind::Increased)] },
        ]);
        let closes = HashMap::from([closes("000001", &[(17, 100), (18, 110)]), closes("000002", &[(17, 100), (18, 95)])]);
        let scored = score(&moves, &closes, 1);
        assert_eq!((scored.measured_days, scored.compared_days), (1, 2));
        assert_eq!(scored.last_day, Some(api::KstDate(day(17))));
        let bought = scored.rows[0].bought.as_ref().unwrap();
        assert_eq!(bought.count, 1);
        assert!((bought.average_pct - 10.0).abs() < 1e-9);
        assert!((scored.rows[0].sold.as_ref().unwrap().average_pct + 5.0).abs() < 1e-9);
        assert!(score(&moves, &closes, 5).rows.is_empty());
    }

    #[test]
    fn news_starts_after_the_day_already_seen() {
        let moves = one_fund(vec![
            DayMoves { day: day(17), moves: vec![fund_move("000001", EtfChangeKind::Added)] },
            DayMoves { day: day(18), moves: vec![fund_move("000001", EtfChangeKind::Removed), fund_move("000002", EtfChangeKind::Added)] },
        ]);
        let codes = HashSet::from([stock("000001")]);
        let after_first = news(&moves, &codes, Some(day(17)));
        assert_eq!(after_first.items.len(), 1);
        assert_eq!(after_first.items[0].removed_funds, ["시험액티브"]);
        assert_eq!(after_first.items[0].selling_etf_count, 1);
        assert_eq!(news(&moves, &codes, None).items, []);
        assert_eq!(news(&moves, &codes, None).latest_day, Some(api::KstDate(day(18))));
        assert_eq!(news(&moves, &codes, Some(day(18))).items, []);
    }
}
