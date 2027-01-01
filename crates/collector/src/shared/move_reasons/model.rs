use std::collections::HashMap;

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
    pub traded_at: Option<i64>,
}

const CLOSE_GRACE_SECS: i64 = 60;
const EVENING_QUIET_SECS: i64 = 30 * 60;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SessionQuotes {
    pub live: HashMap<String, CommonStockQuote>,
    pub stopped_at: HashMap<String, i64>,
    pub stopped: HashMap<String, CommonStockQuote>,
}

impl SessionQuotes {
    pub fn split(quotes: HashMap<String, CommonStockQuote>, at: i64, regular_close: i64) -> Self {
        let traded_from = regular_close + CLOSE_GRACE_SECS;
        if at < traded_from {
            return Self { live: quotes, ..Self::default() };
        }
        let evening_trade = |quote: &CommonStockQuote| quote.traded_at.filter(|traded| *traded >= traded_from);
        let (live, stopped): (HashMap<_, _>, HashMap<_, _>) =
            quotes.into_iter().partition(|(_, quote)| evening_trade(quote).is_some_and(|traded| at - traded < EVENING_QUIET_SECS));
        let stopped_at = stopped.iter().map(|(code, quote)| (code.clone(), evening_trade(quote).unwrap_or(regular_close))).collect();
        Self { live, stopped_at, stopped }
    }

    pub fn is_empty(&self) -> bool {
        self.live.is_empty() && self.stopped_at.is_empty()
    }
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
