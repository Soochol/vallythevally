use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, SymbolCode, UnixSeconds};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum FinancialPeriod { Q, Y }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialUpdateStatus { Idle, Planning, Collecting, Pausing, Paused, Stopped, Checking, Ready, PartialFailure, Interrupted, Failed, NotConfigured }

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialUpdatePhase { Planning, #[default] Recent, Changes, History, Complete }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialUpdateStopReason { User, Storage, Interrupted, NotConfigured, Authentication, RateLimited }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialUpdateFailure { pub code: String, pub name: String, pub reason: Option<String>, pub failure: Option<String> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialUpdatePage {
    #[ts(type = "number")]
    pub id: u64,
    pub status: FinancialUpdateStatus,
    pub phase: FinancialUpdatePhase,
    pub stop_reason: Option<FinancialUpdateStopReason>,
    pub next_check_at: Option<UnixSeconds>,
    pub can_resume: bool,
    pub automatic: bool,
    pub latest_check_pending: bool,
    pub history_completed_companies: usize,
    pub history_failed_companies: usize,
    pub recent_failed_companies: usize,
    pub history_complete: bool,
    pub from_year: i32,
    pub through_year: i32,
    pub total_symbols: usize,
    pub processed_symbols: usize,
    pub unsupported_symbols: usize,
    pub unverified_symbols: usize,
    pub unverified_dividends: usize,
    pub total_companies: usize,
    pub completed_companies: usize,
    pub failed_companies: usize,
    pub started_at: Option<UnixSeconds>,
    pub last_checked_at: Option<UnixSeconds>,
    pub failure: Option<String>,
    pub failures: Vec<FinancialUpdateFailure>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialMetric { Revenue, OperatingIncome, OwnerRoe, InvestingCashFlow, Dps, DebtRatio }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialValueStatus { Available, Unpublished, MissingItem, NotCalculable, Failed, Pending, Unsupported }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialReason {
    AnnualOnly, ShareClassUnverified, AccountMappingUnverified, AmbiguousAccount,
    AmountMissing, PeriodUnverified, PeriodMismatch, ShortPeriod, PeriodOverlap,
    MissingComparison, BasisChanged, CurrencyMismatch, NonPositiveEquity,
    NonPositiveAverageEquity, NonFiniteResult, ReceiptMismatch, RefreshIncomplete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialReportingPeriod { Instant { date: String }, Duration { start: String, end: String } }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum FinancialBasis { CFS, OFS }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialInputStatus { Available, MissingReport, Unpublished, MissingItem, NotCalculable, Failed, Pending }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FinancialInputUsage { Value, Comparison, ReportingPeriod }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialInput {
    pub business_year: i32,
    pub report_code: String,
    pub usage: FinancialInputUsage,
    pub status: FinancialInputStatus,
    pub reason: Option<FinancialReason>,
    pub role: String,
    pub amount: Option<String>,
    pub period: Option<FinancialReportingPeriod>,
    pub verification_reason: Option<String>,
    pub basis: Option<FinancialBasis>,
    pub currency: Option<String>,
    pub receipt: Option<String>,
    pub disclosed_at: Option<String>,
    pub context_id: Option<String>,
    pub source_file: Option<String>,
    pub fields: std::collections::BTreeMap<String, String>,
    pub checked_at: Option<UnixSeconds>,
    pub last_success_at: Option<UnixSeconds>,
    pub failure: Option<String>,
    #[ts(type = "number")]
    pub refresh_version: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialPoint {
    pub business_year: i32,
    pub report_code: String,
    pub status: FinancialValueStatus,
    pub reason: Option<FinancialReason>,
    pub value: Option<f64>,
    pub reported_value: Option<f64>,
    pub period: Option<FinancialReportingPeriod>,
    pub price_bucket: Option<UnixSeconds>,
    pub basis: Option<FinancialBasis>,
    pub currency: Option<String>,
    pub inputs: Vec<FinancialInput>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialSeries { pub metric: FinancialMetric, pub points: Vec<FinancialPoint> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialProgress {
    pub total: usize,
    pub completed: usize,
    pub failed: usize,
    pub pending: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FinancialsPage {
    pub symbol: SymbolCode,
    pub period: FinancialPeriod,
    pub status: String,
    pub reason: Option<String>,
    pub failure: Option<String>,
    pub corp_code: Option<String>,
    pub fiscal_month: Option<u8>,
    pub share_class: Option<String>,
    pub share_class_reason: Option<String>,
    pub last_checked_at: Option<UnixSeconds>,
    pub last_attempt_at: Option<UnixSeconds>,
    pub disclosure_failure: Option<String>,
    #[ts(type = "number")]
    pub refresh_version: u64,
    #[ts(type = "number")]
    pub disclosure_version: u64,
    pub latest_corrections: bool,
    pub progress: FinancialProgress,
    pub series: Vec<FinancialSeries>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CompanyFigures {
    pub year: i32,
    pub quarter: Option<u8>,
    pub announced_at: Option<KstDate>,
    pub disclosed_at: Option<KstDate>,
    pub operating_cash_flow: Option<f64>,
    pub capital_spending: Option<f64>,
    pub dividends_paid: Option<f64>,
    pub treasury_purchases: Option<f64>,
    pub owner_profit: Option<f64>,
    pub owner_equity: Option<f64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InventoryParts {
    pub finished: f64,
    pub in_progress: f64,
    pub materials: f64,
    pub other: f64,
}

impl InventoryParts {
    pub fn total(&self) -> f64 {
        self.finished + self.in_progress + self.materials + self.other
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InventorySegment {
    pub name: String,
    pub parts: InventoryParts,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CompanyInventory {
    pub year: i32,
    pub quarter: u8,
    pub whole: InventoryParts,
    pub segments: Vec<InventorySegment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AnnouncedProfit {
    pub year: i32,
    pub quarter: u8,
    pub announced_at: KstDate,
    pub operating_profit: f64,
    pub receipt_no: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CompanyFiling {
    pub date: KstDate,
    pub name: String,
    pub is_subsidiary: bool,
    pub is_correction: bool,
    pub receipt_no: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RestatedFigure {
    pub metric: FinancialMetric,
    pub year: i32,
    pub quarter: Option<u8>,
    pub value: Option<f64>,
    pub disclosed_at: KstDate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CompanyFiguresPage {
    pub symbol: SymbolCode,
    pub quarters: Vec<CompanyFigures>,
    pub years: Vec<CompanyFigures>,
    pub inventories: Vec<CompanyInventory>,
    pub announced_profits: Vec<AnnouncedProfit>,
    pub filings: Vec<CompanyFiling>,
    pub restated: Vec<RestatedFigure>,
    pub share_count: Option<f64>,
}
