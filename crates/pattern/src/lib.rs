mod indicators;
mod index;
mod score;
mod search;
mod types;

pub use indicators::{
    BarColumns, SeriesIndicators, classify_alignment, classify_bar_position, classify_slope,
    compute_series_indicators,
};
pub use index::{PatternIndex, StockSeries};
pub use search::{deduplicate_nms, search, search_with_cancel};
pub use types::{
    ATR_PERIOD, Alignment, BarFeatures, BarPosition, CONVERGENCE_THRESHOLD, CandleDirection,
    ComponentScales, ComponentScores, ComponentWeights, DirectionMatch, FrameFilter,
    MA_DIST_CLAMP, MAX_WINDOW_BARS, MIN_FRAME_BARS, MIN_WINDOW_BARS, PatternError, PatternMatch,
    PatternRef, ReferenceLocation, SLOPE20_THRESHOLD, SLOPE60_THRESHOLD, ScoringConfig,
    SearchFilters, SearchOutput, SearchStats, Slope, StockScope, TrendFrame, VMA_PERIOD,
    VOL_SPIKE_THRESHOLD, VolumeFilter,
};
