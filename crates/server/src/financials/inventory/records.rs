use domain::KstTime;
use sqlx::Row;

use crate::api::CompanyInventory;
use super::{Inventory, InventoryReport};
use super::super::{model::Failure, store::Store};

const READER: i64 = 1;
const TRIES: i64 = 5;
const TRY_AGAIN_SECS: i64 = 24 * 60 * 60;
pub const TABLE: &str = "CREATE TABLE IF NOT EXISTS inventory_reports (corp_code TEXT NOT NULL, business_year INTEGER NOT NULL, quarter INTEGER NOT NULL, receipt_no TEXT NOT NULL, total REAL NOT NULL, tries INTEGER NOT NULL DEFAULT 0, try_at INTEGER, reader INTEGER, read_at INTEGER, body TEXT, PRIMARY KEY(corp_code, business_year, quarter))";
pub const ORDER: &str = "CREATE INDEX IF NOT EXISTS idx_inventory_reports_period ON inventory_reports (business_year, quarter)";

fn storage(_: sqlx::Error) -> Failure { Failure::Storage }

impl Store {
    pub async fn want_inventories(&self, reports: &[InventoryReport]) -> Result<(), Failure> {
        let mut tx = self.inventory_pool().begin().await.map_err(storage)?;
        for report in reports {
            sqlx::query("INSERT INTO inventory_reports (corp_code, business_year, quarter, receipt_no, total) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(corp_code, business_year, quarter) DO UPDATE SET receipt_no = excluded.receipt_no, total = excluded.total, tries = 0, try_at = NULL, reader = NULL, read_at = NULL, body = NULL
                WHERE receipt_no != excluded.receipt_no OR total != excluded.total")
                .bind(&report.corp_code).bind(report.business_year).bind(report.quarter).bind(&report.receipt_no).bind(report.total)
                .execute(&mut *tx).await.map_err(storage)?;
        }
        tx.commit().await.map_err(storage)
    }

    pub async fn next_inventory(&self, now: KstTime) -> Result<Option<InventoryReport>, Failure> {
        let row = sqlx::query("SELECT corp_code, business_year, quarter, receipt_no, total FROM inventory_reports WHERE (reader IS NULL OR reader < ?) AND (try_at IS NULL OR try_at <= ?) ORDER BY business_year DESC, quarter DESC, corp_code LIMIT 1")
            .bind(READER).bind(now.unix()).fetch_optional(self.inventory_pool()).await.map_err(storage)?;
        Ok(row.map(|row| InventoryReport { corp_code: row.get("corp_code"), business_year: row.get("business_year"), quarter: row.get("quarter"), receipt_no: row.get("receipt_no"), total: row.get("total") }))
    }

    pub async fn inventories_read_since(&self, since: KstTime) -> Result<i64, Failure> {
        sqlx::query_scalar("SELECT COUNT(*) FROM inventory_reports WHERE read_at >= ?").bind(since.unix()).fetch_one(self.inventory_pool()).await.map_err(storage)
    }

    pub async fn save_inventory(&self, report: &InventoryReport, found: Option<&Inventory>, now: KstTime) -> Result<(), Failure> {
        let body = found.map(serde_json::to_string).transpose().map_err(|_| Failure::Storage)?;
        sqlx::query("UPDATE inventory_reports SET reader = ?, read_at = ?, tries = 0, try_at = NULL, body = ? WHERE corp_code = ? AND business_year = ? AND quarter = ? AND receipt_no = ?")
            .bind(READER).bind(now.unix()).bind(body).bind(&report.corp_code).bind(report.business_year).bind(report.quarter).bind(&report.receipt_no)
            .execute(self.inventory_pool()).await.map_err(storage)?;
        Ok(())
    }

    pub async fn postpone_inventory(&self, report: &InventoryReport, now: KstTime) -> Result<(), Failure> {
        let tries: i64 = sqlx::query_scalar("UPDATE inventory_reports SET tries = tries + 1, try_at = ? WHERE corp_code = ? AND business_year = ? AND quarter = ? AND receipt_no = ? RETURNING tries")
            .bind(now.plus_secs(TRY_AGAIN_SECS).unix()).bind(&report.corp_code).bind(report.business_year).bind(report.quarter).bind(&report.receipt_no)
            .fetch_optional(self.inventory_pool()).await.map_err(storage)?.unwrap_or(0);
        if tries >= TRIES { self.save_inventory(report, None, now).await } else { Ok(()) }
    }

    pub async fn inventories(&self, corp: &str) -> Result<Vec<CompanyInventory>, Failure> {
        if !self.has_table("inventory_reports").await? { return Ok(Vec::new()); }
        let rows = sqlx::query("SELECT business_year, quarter, body FROM inventory_reports WHERE corp_code = ? AND body IS NOT NULL ORDER BY business_year, quarter").bind(corp).fetch_all(self.inventory_pool()).await.map_err(storage)?;
        rows.into_iter().map(|row| {
            let Inventory { whole, segments } = serde_json::from_str(row.get::<&str, _>("body")).map_err(|_| Failure::Storage)?;
            Ok(CompanyInventory { year: row.get("business_year"), quarter: row.get("quarter"), whole, segments })
        }).collect()
    }
}
