use std::path::{Path, PathBuf};

use browser_contract::{self as api, Market};
use serde::{Deserialize, Serialize};

pub const FLOW_DAYS_FOLDER: &str = "market-flow-days";
pub const FLOW_DAYS_FILE: &str = "days.jsonl";
pub const MAX_RETAINED_DAYS: usize = 1_300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowInvestors {
    pub individual_eok: i64,
    pub foreign_eok: i64,
    pub institution_eok: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FlowProgram {
    pub arbitrage_eok: f64,
    pub non_arbitrage_eok: f64,
    pub total_eok: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FlowDayRecord {
    pub day: api::KstDate,
    pub market: Market,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub investors: Option<FlowInvestors>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<FlowProgram>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trade_value_eok: Option<f64>,
}

impl FlowDayRecord {
    pub fn blank(market: Market, day: domain::KstDate) -> FlowDayRecord {
        FlowDayRecord { day: api::KstDate(day), market, investors: None, program: None, trade_value_eok: None }
    }
}

impl super::day_ledger::DayRow for FlowDayRecord {
    fn market(&self) -> Market {
        self.market
    }

    fn day(&self) -> api::KstDate {
        self.day
    }

    fn absorb(&mut self, newer: &FlowDayRecord) {
        self.investors = newer.investors.or(self.investors);
        self.program = newer.program.or(self.program);
        self.trade_value_eok = newer.trade_value_eok.or(self.trade_value_eok);
    }
}

impl super::overview::Ledger for FlowDayRecord {
    const NAME: &'static str = "시장 수급";

    fn path(root: &Path) -> PathBuf {
        ledger_path(root)
    }

    fn parse(text: &str) -> (Vec<Self>, u64) {
        parse_records(text)
    }
}

pub fn ledger_path(root: &Path) -> PathBuf {
    root.join(FLOW_DAYS_FOLDER).join(FLOW_DAYS_FILE)
}

pub fn parse_records(text: &str) -> (Vec<FlowDayRecord>, u64) {
    super::day_ledger::parse_rows(text)
}

pub fn read_records(path: &Path) -> std::io::Result<Option<(Vec<FlowDayRecord>, u64)>> {
    super::day_ledger::read_rows(path)
}

pub fn merge_days(path: &Path, incoming: impl IntoIterator<Item = FlowDayRecord>) -> std::io::Result<usize> {
    super::day_ledger::merge_rows(path, incoming, MAX_RETAINED_DAYS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(offset: i64) -> domain::KstDate {
        domain::KstDate::new(2026, 1, 1).unwrap().add_days(offset)
    }

    fn investors(foreign_eok: i64) -> FlowInvestors {
        FlowInvestors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0 }
    }

    #[test]
    fn merge_fills_missing_parts_and_keeps_known_ones() {
        let tmp = tempfile::tempdir().unwrap();
        let path = ledger_path(tmp.path());
        let traded = FlowDayRecord { trade_value_eok: Some(90_000.0), ..FlowDayRecord::blank(Market::Kospi, day(0)) };
        assert_eq!(merge_days(&path, [traded]).unwrap(), 1);
        assert_eq!(merge_days(&path, [traded]).unwrap(), 0);
        let flow = FlowDayRecord { investors: Some(investors(1_200)), ..FlowDayRecord::blank(Market::Kospi, day(0)) };
        assert_eq!(merge_days(&path, [flow, FlowDayRecord::blank(Market::Kosdaq, day(0))]).unwrap(), 2);

        let (rows, errors) = read_records(&path).unwrap().unwrap();
        assert_eq!(errors, 0);
        assert_eq!(rows.len(), 2);
        let kospi = rows.iter().find(|row| row.market == Market::Kospi).unwrap();
        assert_eq!((kospi.investors, kospi.trade_value_eok), (Some(investors(1_200)), Some(90_000.0)));
    }

    #[test]
    fn merge_keeps_the_newest_days_of_each_market() {
        let tmp = tempfile::tempdir().unwrap();
        let path = ledger_path(tmp.path());
        let rows = (0..(MAX_RETAINED_DAYS as i64 + 5)).map(|offset| FlowDayRecord { trade_value_eok: Some(1.0), ..FlowDayRecord::blank(Market::Kospi, day(offset)) });
        merge_days(&path, rows.chain([FlowDayRecord::blank(Market::Kosdaq, day(0))])).unwrap();

        let (rows, _) = read_records(&path).unwrap().unwrap();
        let kospi: Vec<_> = rows.iter().filter(|row| row.market == Market::Kospi).collect();
        assert_eq!(kospi.len(), MAX_RETAINED_DAYS);
        assert_eq!(kospi.first().unwrap().day.0, day(5));
        assert_eq!(rows.iter().filter(|row| row.market == Market::Kosdaq).count(), 1);
    }

    #[test]
    fn parse_skips_broken_lines_and_joins_repeated_days() {
        let first = serde_json::to_string(&FlowDayRecord { trade_value_eok: Some(5.0), ..FlowDayRecord::blank(Market::Kosdaq, day(1)) }).unwrap();
        let second = serde_json::to_string(&FlowDayRecord { investors: Some(investors(7)), ..FlowDayRecord::blank(Market::Kosdaq, day(1)) }).unwrap();
        let (rows, errors) = parse_records(&format!("{first}\nnot-json\n{second}\n{{\"day\":\"2026-01-04\""));
        assert_eq!(errors, 2);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].trade_value_eok, rows[0].investors), (Some(5.0), Some(investors(7))));
    }
}
