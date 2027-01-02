pub(super) mod markup;
mod records;
mod table;

use domain::KstTime;
use serde::{Deserialize, Serialize};

use crate::api::{InventoryParts, InventorySegment};
use super::{Financials, calculate::number, client::field, documents::WantedDocument, model::{Account, Collection, Failure, REPORT_CODES, Report}, store::Store};

pub(super) use records::{ORDER, TABLE};
pub use table::read_inventory;

const REPORTS_KEPT: usize = 12;
const WON: &str = "KRW";
const NAMES: [&str; 2] = ["재고자산", "유동재고자산"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Inventory {
    pub whole: InventoryParts,
    pub segments: Vec<InventorySegment>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct InventoryReport {
    pub corp_code: String,
    pub business_year: i32,
    pub quarter: u8,
    pub receipt_no: String,
    pub total: f64,
}

fn is_inventory(account: &Account) -> bool {
    let id = field(&account.fields, "account_id");
    let name: String = field(&account.fields, "account_nm").split_whitespace().collect();
    field(&account.fields, "sj_div") == "BS" && field(&account.fields, "currency") == WON && (matches!(id, "ifrs-full_Inventories" | "ifrs_Inventories") || NAMES.contains(&name.as_str()))
}

fn inventory_report(corp: &str, report: &Report) -> Option<InventoryReport> {
    let account = report.statement.data.as_ref()?.accounts.iter().find(|account| is_inventory(account))?;
    let quarter = REPORT_CODES.iter().position(|code| *code == report.report_code)? + 1;
    let total = number(field(&account.fields, "thstrm_amount")).filter(|total| *total > 0.0)?;
    Some(InventoryReport { corp_code: corp.into(), business_year: report.business_year, quarter: u8::try_from(quarter).ok()?, receipt_no: field(&account.fields, "rcept_no").into(), total })
}

pub(super) fn latest_reports(corp: &str, collection: &Collection) -> Vec<InventoryReport> {
    let mut reports: Vec<_> = collection.reports.values().filter_map(|report| inventory_report(corp, report)).collect();
    reports.sort_by_key(|report| std::cmp::Reverse((report.business_year, report.quarter)));
    reports.truncate(REPORTS_KEPT);
    reports
}

impl WantedDocument for InventoryReport {
    fn receipt_no(&self) -> &str { &self.receipt_no }

    async fn next(store: &Store, now: KstTime) -> Result<Option<Self>, Failure> { store.next_inventory(now).await }

    async fn save(&self, store: &Store, markup: Option<String>, now: KstTime) -> Result<(), Failure> {
        let total = self.total;
        let found = tokio::task::spawn_blocking(move || markup.and_then(|markup| read_inventory(&markup, total))).await.map_err(|_| Failure::InvalidResponse)?;
        store.save_inventory(self, found.as_ref(), now).await
    }

    async fn postpone(&self, store: &Store, now: KstTime) -> Result<(), Failure> { store.postpone_inventory(self, now).await }
}

impl Financials {
    pub(super) async fn inventories(&self, corp: &str) -> Vec<crate::api::CompanyInventory> {
        let found = async {
            match self.readable().await? { Some(store) => store.inventories(corp).await, None => Ok(Vec::new()) }
        }.await;
        found.unwrap_or_else(|failure: Failure| {
            tracing::error!(corp, ?failure, "재고 항목을 읽지 못했습니다");
            Vec::new()
        })
    }
}
