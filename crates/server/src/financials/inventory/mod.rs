pub(super) mod markup;
mod records;
mod table;

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::api::{InventoryParts, InventorySegment};
use super::{Financials, calculate::number, client::field, model::{Account, Collection, Failure, Interrupt, REPORT_CODES, Report}, schedule::next_check};

pub(super) use records::{ORDER, TABLE};
pub use table::read_inventory;

const REPORTS_KEPT: usize = 12;
const DOCUMENTS_A_DAY: i64 = 5_000;
const FAILURES_IN_A_ROW: usize = 3;
const IDLE: Duration = Duration::from_secs(10 * 60);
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

impl Financials {
    pub async fn read_inventories(&self) -> Result<usize, Failure> {
        let Some(client) = &self.client else { return Ok(0); };
        let store = self.store()?;
        let mut read = 0;
        let mut failures = 0;
        loop {
            let now = self.clock.now();
            let day_start = market_time::kst(now.kst_date(), 0, 0, 0);
            if self.control.extra_reading_held(store).await || store.inventories_read_since(day_start).await? >= DOCUMENTS_A_DAY { return Ok(read); }
            let Some(report) = store.next_inventory(now).await? else { return Ok(read); };
            let found = match client.document_checked(&report.receipt_no, || self.control.is_paused()).await {
                Ok(markup) => {
                    let total = report.total;
                    tokio::task::spawn_blocking(move || read_inventory(&markup, total)).await.map_err(|_| Failure::InvalidResponse)?
                }
                Err(Interrupt::Failure(Failure::SourceUnavailable)) => None,
                Err(Interrupt::Halt(_)) => return Ok(read),
                Err(Interrupt::Failure(failure @ (Failure::Network | Failure::Remote | Failure::InvalidResponse))) => {
                    store.postpone_inventory(&report, now).await?;
                    failures += 1;
                    if failures == FAILURES_IN_A_ROW { return Err(failure); }
                    continue;
                }
                Err(Interrupt::Failure(failure)) => return Err(failure),
            };
            store.save_inventory(&report, found.as_ref(), now).await?;
            read += 1;
            failures = 0;
        }
    }

    pub fn start_inventories(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            loop {
                let mut next = service.clock.now();
                if service.may_write() {
                    match service.read_inventories().await {
                        Ok(0) => {}
                        Ok(read) => tracing::info!(read, "공시 본문에서 재고 항목을 읽었습니다"),
                        Err(failure) => {
                            tracing::warn!(?failure, "공시 본문에서 재고 항목을 읽지 못했습니다");
                            if matches!(failure, Failure::RateLimited | Failure::Authentication) { next = next_check(service.clock.now()).plus_secs(IDLE.as_secs() as i64); }
                        }
                    }
                }
                service.clock.sleep_until(next.max(service.clock.now().plus_secs(IDLE.as_secs() as i64))).await;
            }
        })
    }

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
