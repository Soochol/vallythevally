use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;
use std::time::Duration;

use domain::{KstDate, StockCode};

use super::memory::Edition;
use super::period::CalendarPeriod;
use super::rules::Invalid;
use super::store::{StoreError, price_of};
use super::{HistoryFailure, IndicatorSources, Screener, bound, screen_keys};
use crate::api::{
    self, BarField, Screen, ScreenerFunnel, ScreenerFunnelRange, ScreenerFunnelRequest, ScreenerFunnelStep, ScreenerHistoryRequest, ScreenerHistorySort, ScreenerLine, ScreenerLineLevel, ScreenerLines,
    ScreenerLinesRequest, ScreenerNearRow, ScreenerRow,
};
use crate::http::ApiFailure;
use crate::setup_documents::parse_stored_screen;

pub const LINE_BARS: usize = 60;
pub const MAX_LINE_ROWS: usize = 100;
pub const MAX_NEAR_ROWS: usize = 100;
const FUNNEL_TIME: Duration = Duration::from_secs(8);

fn with_clauses(screen: &Screen, clauses: &[Range<usize>], keep: impl Fn(usize) -> bool) -> Screen {
    let mut conditions = Vec::new();
    let mut or_with_previous = Vec::new();
    for clause in clauses.iter().enumerate().filter(|(at, _)| keep(*at)).map(|(_, clause)| clause) {
        for at in clause.clone() {
            if at > clause.start {
                or_with_previous.push(conditions.len() as u32);
            }
            conditions.push(screen.conditions[at].clone());
        }
    }
    Screen { conditions, or_with_previous, ..screen.clone() }
}

fn near_row(row: &ScreenerRow) -> ScreenerNearRow {
    ScreenerNearRow {
        symbol: row.symbol.clone(),
        name: row.name.clone(),
        close: row.close,
        change_rate: row.change_rate,
        latest_bar_date: row.latest_bar_date,
        traded_million_won: row.traded_million_won,
    }
}

fn near_rows(without: &[ScreenerRow], all: &[ScreenerRow]) -> Vec<ScreenerNearRow> {
    let matched: HashSet<&str> = all.iter().map(|row| row.symbol.0.as_str()).collect();
    let mut near: Vec<ScreenerNearRow> = without.iter().filter(|row| !matched.contains(row.symbol.0.as_str())).map(near_row).collect();
    near.sort_by(|a, b| b.traded_million_won.cmp(&a.traded_million_won).then_with(|| a.symbol.0.cmp(&b.symbol.0)));
    near.truncate(MAX_NEAR_ROWS);
    near
}

fn without_clause(clauses: usize, dropped: usize) -> Vec<usize> {
    (0..clauses).filter(|&at| at != dropped).collect()
}

fn kept_sets(clauses: usize) -> Vec<Vec<usize>> {
    let prefixes = (1..=clauses).rev().map(|end| (0..end).collect());
    let without = (0..clauses).map(|dropped| without_clause(clauses, dropped));
    let mut sets: Vec<Vec<usize>> = Vec::new();
    for set in prefixes.chain(without) {
        if !set.is_empty() && !sets.contains(&set) {
            sets.push(set);
        }
    }
    sets
}

impl Screener {
    pub async fn funnel(self: &Arc<Self>, request: &ScreenerFunnelRequest, sources: IndicatorSources, owner: &str, from_shared_data_only: bool) -> Result<ScreenerFunnel, HistoryFailure> {
        parse_stored_screen(&request.screen).map_err(ApiFailure::from)?;
        let clauses = request.screen.clauses();
        let deadline = tokio::time::Instant::now() + FUNNEL_TIME;
        let mut found = Found::default();
        for kept in kept_sets(clauses.len()) {
            let screen = with_clauses(&request.screen, &clauses, |at| kept.contains(&at));
            let run = async {
                match request.past {
                    Some(range) => self.past_count(screen, range, sources.clone(), owner).await.map(Judged::Count),
                    None => Ok(Judged::Rows(self.rows_now(&screen, sources.clone(), from_shared_data_only).await?)),
                }
            };
            match tokio::time::timeout_at(deadline, run).await {
                Ok(judged) => found.0.insert(kept, judged?),
                Err(_) => break,
            };
        }
        let everything: Vec<usize> = (0..clauses.len()).collect();
        let steps = clauses
            .iter()
            .enumerate()
            .map(|(at, clause)| {
                let without = without_clause(clauses.len(), at);
                ScreenerFunnelStep {
                    first: clause.start as u32,
                    last: clause.end as u32 - 1,
                    count: found.count(&everything[..=at]),
                    without: found.count(&without),
                    near: found.rows(&without).zip(found.rows(&everything)).map_or_else(Vec::new, |(without, all)| near_rows(without, all)),
                }
            })
            .collect();
        Ok(ScreenerFunnel { steps })
    }

    async fn rows_now(self: &Arc<Self>, screen: &Screen, sources: IndicatorSources, from_shared_data_only: bool) -> Result<Vec<ScreenerRow>, ApiFailure> {
        if self.shared.get().is_none() {
            return Err(ApiFailure::new(api::ApiErrorCode::NotPrepared, "공용 시세가 있는 서버에서만 조건별 종목 수를 셉니다"));
        }
        let runnable = bound(parse_stored_screen(screen)?, sources).await?;
        Ok(self.run_screen(runnable, screen_keys(screen), from_shared_data_only).await?.rows)
    }

    async fn past_count(&self, screen: Screen, range: ScreenerFunnelRange, sources: IndicatorSources, owner: &str) -> Result<u32, HistoryFailure> {
        let request = ScreenerHistoryRequest { screen, from: range.from, to: range.to, sort: ScreenerHistorySort::DayDesc, limit: Some(1) };
        Ok(self.run_history_screen(request, sources, &format!("funnel:{owner}")).await?.total)
    }

    pub async fn day_lines(&self, request: ScreenerLinesRequest) -> Result<ScreenerLines, ApiFailure> {
        if request.rows.len() > MAX_LINE_ROWS {
            return Err(Invalid::new(format!("한 번에 {MAX_LINE_ROWS}종목까지 받을 수 있습니다: {}", request.rows.len())).into());
        }
        let edition = self.current_edition().await?;
        let lines = request
            .rows
            .into_iter()
            .filter_map(|row| line_of(&edition, &row.symbol.0, row.day.0, request.level).transpose())
            .collect::<Result<Vec<ScreenerLine>, StoreError>>()?;
        Ok(ScreenerLines { lines })
    }
}

enum Judged {
    Rows(Vec<ScreenerRow>),
    Count(u32),
}

#[derive(Default)]
struct Found(HashMap<Vec<usize>, Judged>);

impl Found {
    fn count(&self, kept: &[usize]) -> Option<u32> {
        self.0.get(kept).map(|judged| match judged {
            Judged::Rows(rows) => rows.len() as u32,
            Judged::Count(count) => *count,
        })
    }

    fn rows(&self, kept: &[usize]) -> Option<&[ScreenerRow]> {
        match self.0.get(kept) {
            Some(Judged::Rows(rows)) => Some(rows),
            Some(Judged::Count(_)) | None => None,
        }
    }
}

fn line_of(edition: &Edition, symbol: &str, day: KstDate, level: Option<ScreenerLineLevel>) -> Result<Option<ScreenerLine>, StoreError> {
    let Some(stock) = StockCode::parse(symbol).ok().and_then(|code| edition.stock_position(&code)) else { return Ok(None) };
    let bars = edition.bars(CalendarPeriod::Day);
    let range = bars.range(stock);
    let calendar = edition.calendar();
    let cells = bars.cells(range.clone());
    let end = cells.partition_point(|&cell| calendar[cell as usize] <= day);
    let Some(&last_cell) = cells[..end].last() else { return Ok(None) };
    let last_day = calendar[last_cell as usize];
    let first = end.saturating_sub(LINE_BARS);
    let close = bars.column(BarField::Close);
    let traded = bars.column(BarField::TradedValue);
    let closes = (first..end).map(|at| Ok(price_of(close.at(range.start + at) as u64)?.to_f64())).collect::<Result<Vec<f64>, StoreError>>()?;
    let before = if last_day == day { end - 1 } else { end };
    let level = level.filter(|level| matches!(level.field, BarField::Open | BarField::High | BarField::Low | BarField::Close)).and_then(|level| {
        let column = bars.column(level.field);
        let from = before.saturating_sub((level.n as usize).saturating_sub(1));
        (from..before).map(|at| column.at(range.start + at)).max()
    });
    Ok(Some(ScreenerLine {
        symbol: api::SymbolCode(symbol.to_owned()),
        day: api::KstDate(day),
        last_day: api::KstDate(last_day),
        closes,
        traded_million_won: (first..end).map(|at| traded.at(range.start + at) as u64).collect(),
        level: level.map(|centi| price_of(centi as u64).map(|price| price.to_f64())).transpose()?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_prefix_and_every_screen_without_one_clause_is_judged_once() {
        assert_eq!(kept_sets(3), [vec![0, 1, 2], vec![0, 1], vec![0], vec![1, 2], vec![0, 2]]);
        assert_eq!(kept_sets(1), [vec![0]]);
        assert!(kept_sets(0).is_empty());
    }

    #[test]
    fn a_dropped_clause_leaves_the_other_groups_joined() {
        let price = |min: u64| serde_json::json!({"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": min, "max": null});
        let screen: Screen = serde_json::from_value(serde_json::json!({
            "id": "S1", "name": "묶음", "markets": [], "exclude": [], "conditions": [price(1), price(2), price(3), price(4), price(5)], "orWithPrevious": [1, 4]
        }))
        .unwrap();
        let clauses = screen.clauses();
        assert_eq!(clauses, [0..2, 2..3, 3..5]);
        let kept = with_clauses(&screen, &clauses, |at| at != 1);
        assert_eq!((kept.conditions.len(), kept.or_with_previous), (4, vec![1, 3]));
        let last = with_clauses(&screen, &clauses, |at| at == 2);
        assert_eq!((last.conditions.len(), last.or_with_previous), (2, vec![1]));
    }
}
