mod codec;
mod fold;
mod kiwoom_rows;
mod open;
mod read;
mod rebuild;
mod reuse;
mod schema;
mod types;
mod write;

#[cfg(test)]
mod bench;
#[cfg(test)]
mod tests;

pub use fold::fold_minute_day;
pub use kiwoom_rows::{
    DroppedChartRow, DroppedHistoryRow, parse_after_close_investor_rows, parse_credit_rows, parse_foreign_holding_rows,
    parse_history_daily_bars, parse_history_minute_bars, parse_program_status_rows, parse_stock_investor_chart_rows,
};
pub use open::{HistoryReader, HistoryWriter};
pub use read::{IndexDailyBarSummary, IndexDailyFingerprint, IndexDailyLoad};
pub(crate) use reuse::{ReusedReader, shared_history_path};
pub use types::{
    AdjustmentRatio, AdjustmentState, BasisPoints, CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay,
    HistoryError, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit, MinuteBar, MinuteDay, MinuteOfDay,
    MinuteVenue, PendingAdjustment, ProgramDay, RebuildPlan, Series, SeriesRead, VenueRebuild,
};
