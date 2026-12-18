use std::path::{Path, PathBuf};

use browser_contract::{self as api, Market};
use serde::{Deserialize, Serialize};

use super::flow_days::MAX_RETAINED_DAYS;

pub const CREDIT_DAYS_FOLDER: &str = "market-credit-days";
pub const CREDIT_DAYS_FILE: &str = "days.jsonl";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreditDayRecord {
    pub day: api::KstDate,
    pub market: Market,
    pub balance_eok: i64,
}

impl super::day_ledger::DayRow for CreditDayRecord {
    fn market(&self) -> Market {
        self.market
    }

    fn day(&self) -> api::KstDate {
        self.day
    }

    fn absorb(&mut self, newer: &CreditDayRecord) {
        *self = *newer;
    }
}

impl super::overview::Ledger for CreditDayRecord {
    const NAME: &'static str = "신용융자 잔고";

    fn path(root: &Path) -> PathBuf {
        ledger_path(root)
    }

    fn parse(text: &str) -> (Vec<Self>, u64) {
        super::day_ledger::parse_rows(text)
    }
}

pub fn ledger_path(root: &Path) -> PathBuf {
    root.join(CREDIT_DAYS_FOLDER).join(CREDIT_DAYS_FILE)
}

pub fn read_records(path: &Path) -> std::io::Result<Option<(Vec<CreditDayRecord>, u64)>> {
    super::day_ledger::read_rows(path)
}

pub fn merge_days(path: &Path, incoming: impl IntoIterator<Item = CreditDayRecord>) -> std::io::Result<usize> {
    super::day_ledger::merge_rows(path, incoming, MAX_RETAINED_DAYS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(market: Market, offset: i64, balance_eok: i64) -> CreditDayRecord {
        CreditDayRecord { day: api::KstDate(domain::KstDate::new(2026, 1, 1).unwrap().add_days(offset)), market, balance_eok }
    }

    #[test]
    fn a_newer_balance_replaces_the_old_one_and_an_unchanged_merge_writes_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let path = ledger_path(tmp.path());
        assert_eq!(merge_days(&path, [record(Market::Kospi, 0, 190_000), record(Market::Kosdaq, 0, 61_000)]).unwrap(), 2);
        assert_eq!(merge_days(&path, [record(Market::Kospi, 0, 190_000)]).unwrap(), 0);
        assert_eq!(merge_days(&path, [record(Market::Kospi, 0, 190_500), record(Market::Kospi, 1, 191_000)]).unwrap(), 2);

        let (rows, errors) = read_records(&path).unwrap().unwrap();
        assert_eq!(errors, 0);
        assert_eq!(rows, vec![record(Market::Kospi, 0, 190_500), record(Market::Kospi, 1, 191_000), record(Market::Kosdaq, 0, 61_000)]);
    }
}
