pub use shared_data::move_reasons::{
    EPS, EndCause, MoveDirection, MoveReasonEvent, NewsReason, NewsSourceKind, PeerMove, ReasonDetail, ReasonKind,
    ThemeReason, ThemeSource,
};

pub fn meets_abs_threshold(pct: f64, min_abs: f64) -> bool {
    pct.is_finite() && min_abs.is_finite() && pct.abs() + EPS >= min_abs
}

#[derive(Debug, Clone, PartialEq)]
pub struct CommonStockQuote {
    pub code: String,
    pub name: String,
    pub change_pct: f64,
    pub traded_million_won: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeGroup {
    pub source: ThemeSource,
    pub name: String,
    pub members: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NewsTickStats {
    pub list_calls: u32,
    pub article_calls: u32,
    pub failures: u32,
    pub rate_limited: u32,
}
