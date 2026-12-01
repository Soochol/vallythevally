use domain::{Listing, ListingRow, classify};
use serde::{Deserialize, Serialize};

use crate::symbols::Directory;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedRow {
    pub code: String,
    pub name: String,
    pub market_code: String,
    pub company_class_name: String,
    pub nxt_enable: String,
    pub reg_day: String,
    pub audit_info: String,
    pub list_count: String,
}

impl From<&ListingRow> for ListedRow {
    fn from(row: &ListingRow) -> Self {
        ListedRow {
            code: row.code.clone(),
            name: row.name.clone(),
            market_code: row.market_code.clone(),
            company_class_name: row.company_class_name.clone(),
            nxt_enable: row.nxt_enable.clone(),
            reg_day: row.reg_day.clone(),
            audit_info: row.audit_info.clone(),
            list_count: row.list_count.clone(),
        }
    }
}

impl From<&ListedRow> for ListingRow {
    fn from(row: &ListedRow) -> Self {
        ListingRow {
            code: row.code.clone(),
            name: row.name.clone(),
            market_code: row.market_code.clone(),
            company_class_name: row.company_class_name.clone(),
            nxt_enable: row.nxt_enable.clone(),
            reg_day: row.reg_day.clone(),
            audit_info: row.audit_info.clone(),
            list_count: row.list_count.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolsBody {
    pub rows: Vec<ListedRow>,
}

impl SymbolsBody {
    pub fn of(rows: &[ListingRow]) -> SymbolsBody {
        SymbolsBody { rows: rows.iter().map(ListedRow::from).collect() }
    }

    pub fn directory(&self) -> Directory {
        let rows: Vec<ListingRow> = self.rows.iter().map(ListingRow::from).collect();
        directory_of(&rows)
    }
}

pub fn directory_of(rows: &[ListingRow]) -> Directory {
    let mut stocks = Vec::new();
    let mut screener_listing = Vec::new();
    let mut unknown = Vec::new();
    for row in rows {
        match classify(row) {
            Listing::Include(info) => {
                screener_listing.extend(crate::kiwoom::wire::screener_listing(row, &info));
                stocks.push(info);
            }
            Listing::Unknown(why) => unknown.push(why),
        }
    }
    if !unknown.is_empty() {
        tracing::warn!(count = unknown.len(), first = %unknown[0], "종목 목록에 표에 없는 행이 있어 넣지 않았습니다");
    }
    Directory::build(stocks).with_screener_listing(screener_listing)
}
