mod codec;
mod fold;
pub mod kiwoom_rows;
mod open;
mod read;
mod rebuild;
mod schema;
mod types;
mod write;

#[cfg(test)]
mod bench;
#[cfg(test)]
mod tests;

pub use fold::fold_minute_day;
pub use open::{HistoryReader, HistoryWriter};
pub use read::{IndexDailyBarSummary, IndexDailyFingerprint, IndexDailyLoad};
pub use types::{
    AdjustmentRatio, AdjustmentState, BasisPoints, CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay,
    HistoryError, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit, MinuteBar, MinuteDay, MinuteOfDay,
    MinuteVenue, PendingAdjustment, ProgramDay, RebuildPlan, Series, SeriesRead, VenueRebuild,
};
