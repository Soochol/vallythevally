use std::fmt;

pub const MIN_WINDOW_BARS: usize = 3;
pub const MAX_WINDOW_BARS: usize = 15;
pub const ATR_PERIOD: usize = 20;
pub const VMA_PERIOD: usize = 20;
pub const MIN_FRAME_BARS: usize = 65;
pub const CONVERGENCE_THRESHOLD: f64 = 0.03;
pub const SLOPE20_THRESHOLD: f64 = 0.006;
pub const SLOPE60_THRESHOLD: f64 = 0.003;
pub const MA_DIST_CLAMP: f32 = 4.0;
pub const VOL_SPIKE_THRESHOLD: f32 = 0.6;

#[repr(i8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "snake_case"),
    ts(export, rename = "PatternCandleDirection")
)]
pub enum CandleDirection {
    Down = -1,
    Flat = 0,
    Up = 1,
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "snake_case"),
    ts(export, rename = "PatternAlignment")
)]
pub enum Alignment {
    Converging = 0,
    FullBullish = 1,
    ShortBullish = 2,
    Bearish = 3,
    Mixed = 4,
}

impl Alignment {
    pub fn is_bullish(self) -> bool {
        matches!(self, Self::FullBullish | Self::ShortBullish)
    }
}

#[repr(i8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "snake_case"),
    ts(export, rename = "PatternSlope")
)]
pub enum Slope {
    Down = -1,
    Flat = 0,
    Up = 1,
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "snake_case"),
    ts(export, rename = "PatternBarPosition")
)]
pub enum BarPosition {
    Support60 = 0,
    Cross20 = 1,
    Support20 = 2,
    Cross5 = 3,
    Above5 = 4,
    Between5And20 = 5,
    Between20And60 = 6,
    Below60 = 7,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirectionMatch {
    All,
    AtLeast80Percent,
    Any,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VolumeFilter {
    Off,
    Similar,
    Spike,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "camelCase"),
    ts(export, rename = "PatternTrendFrame")
)]
pub struct TrendFrame {
    pub alignment: Alignment,
    pub slope20: Slope,
    pub slope60: Slope,
    pub position: BarPosition,
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "camelCase"),
    ts(export, rename = "PatternBarFeature")
)]
pub struct BarFeatures {
    pub body: f32,
    pub upper_tail: f32,
    pub lower_tail: f32,
    pub gap: f32,
    pub vol_ratio: f32,
    pub ma5_dist: f32,
    pub ma20_dist: f32,
    pub dir: CandleDirection,
}

impl BarFeatures {
    fn all_finite(&self) -> bool {
        self.body.is_finite()
            && self.upper_tail.is_finite()
            && self.lower_tail.is_finite()
            && self.gap.is_finite()
            && self.vol_ratio.is_finite()
            && self.ma5_dist.is_finite()
            && self.ma20_dist.is_finite()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ReferenceLocation {
    pub stock_index: usize,
    pub end_bar: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PatternRef {
    bars: Vec<BarFeatures>,
    frame: TrendFrame,
    location: Option<ReferenceLocation>,
}

impl PatternRef {
    pub fn from_features(
        bars: Vec<BarFeatures>,
        frame: TrendFrame,
        location: Option<ReferenceLocation>,
    ) -> Result<Self, PatternError> {
        let len = bars.len();
        if !(MIN_WINDOW_BARS..=MAX_WINDOW_BARS).contains(&len) {
            return Err(PatternError::InvalidWindowLength { len });
        }
        for (bar, feat) in bars.iter().enumerate() {
            if !feat.all_finite() {
                return Err(PatternError::NonFiniteFeature { bar });
            }
        }
        Ok(Self { bars, frame, location })
    }

    pub fn bars(&self) -> &[BarFeatures] {
        &self.bars
    }

    pub fn len(&self) -> usize {
        self.bars.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bars.is_empty()
    }

    pub fn frame(&self) -> TrendFrame {
        self.frame
    }

    pub fn location(&self) -> Option<ReferenceLocation> {
        self.location
    }

    pub fn with_location(mut self, location: Option<ReferenceLocation>) -> Self {
        self.location = location;
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FrameFilter {
    pub alignment: bool,
    pub slope20: bool,
    pub slope60: bool,
    pub bar_position: bool,
}

impl Default for FrameFilter {
    fn default() -> Self {
        Self { alignment: true, slope20: false, slope60: false, bar_position: false }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum StockScope {
    #[default]
    All,
    Single(usize),
    Subset(Vec<usize>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchFilters {
    pub frame: FrameFilter,
    pub match_ma_position: bool,
    pub use_dtw: bool,
    pub volume: VolumeFilter,
    pub direction: DirectionMatch,
    pub cell_range: Option<(u32, u32)>,
    pub excluded_cells: Option<(u32, u32)>,
    pub stock_scope: StockScope,
}

impl Default for SearchFilters {
    fn default() -> Self {
        Self {
            frame: FrameFilter::default(),
            match_ma_position: false,
            use_dtw: false,
            volume: VolumeFilter::Off,
            direction: DirectionMatch::All,
            cell_range: None,
            excluded_cells: None,
            stock_scope: StockScope::All,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ComponentScales {
    pub body: f32,
    pub tail: f32,
    pub gap: f32,
    pub ma_position: f32,
    pub volume: f32,
}

impl Default for ComponentScales {
    fn default() -> Self {
        Self { body: 1.1, tail: 0.8, gap: 0.8, ma_position: 1.4, volume: 1.6 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ComponentWeights {
    pub body: f32,
    pub tail: f32,
    pub gap: f32,
    pub ma_position: f32,
    pub volume: f32,
}

impl Default for ComponentWeights {
    fn default() -> Self {
        Self { body: 35.0, tail: 25.0, gap: 12.0, ma_position: 18.0, volume: 10.0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScoringConfig {
    pub scales: ComponentScales,
    pub weights: ComponentWeights,
    pub min_score: f32,
    pub max_results: usize,
    pub max_per_stock: usize,
    pub min_separation_bars: usize,
}

impl Default for ScoringConfig {
    fn default() -> Self {
        Self {
            scales: ComponentScales::default(),
            weights: ComponentWeights::default(),
            min_score: 60.0,
            max_results: 30,
            max_per_stock: 3,
            min_separation_bars: 10,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(
    feature = "wire",
    derive(serde::Serialize, serde::Deserialize, ts_rs::TS),
    serde(rename_all = "camelCase"),
    ts(export, rename = "PatternComponentScores")
)]
pub struct ComponentScores {
    pub body: f32,
    pub tail: f32,
    pub gap: f32,
    pub ma_position: Option<f32>,
    pub volume: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PatternMatch {
    pub stock_index: usize,
    pub start_bar: usize,
    pub end_bar: usize,
    pub end_cell: u32,
    pub score: f32,
    pub components: ComponentScores,
    pub dtw_shift: u8,
    pub dir_mismatches: u8,
    pub frame: TrendFrame,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SearchStats {
    pub scanned: u64,
    pub passed_frame: u64,
    pub above_min_score: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchOutput {
    pub matches: Vec<PatternMatch>,
    pub stats: SearchStats,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PatternError {
    ColumnLengthMismatch,
    NonAscendingCells { bar: usize, prev: u32, curr: u32 },
    InvalidOhlc { bar: usize },
    InvalidVolume { bar: usize },
    InvalidWindowLength { len: usize },
    NonFiniteFeature { bar: usize },
    BarRangeOutOfBounds { start_bar: usize, end_bar: usize, len: usize },
    InsufficientHistory { end_bar: usize },
    InvalidScoringConfig(&'static str),
    InvalidCellRange { start: u32, end: u32 },
    InvalidStockIndex { stock_index: usize, stock_count: usize },
    Cancelled,
}

impl fmt::Display for PatternError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ColumnLengthMismatch => write!(f, "봉 열의 길이가 서로 다릅니다."),
            Self::NonAscendingCells { bar, prev, curr } => {
                write!(f, "{bar}번째 봉의 달력 칸({curr})이 직전 칸({prev})보다 크지 않습니다.")
            }
            Self::InvalidOhlc { bar } => write!(f, "{bar}번째 봉의 시가·고가·저가·종가 값이 올바르지 않습니다."),
            Self::InvalidVolume { bar } => write!(f, "{bar}번째 봉의 거래량 값이 올바르지 않습니다."),
            Self::InvalidWindowLength { len } => {
                write!(f, "핵심 구간 길이({len})는 {MIN_WINDOW_BARS}봉 이상 {MAX_WINDOW_BARS}봉 이하여야 합니다.")
            }
            Self::NonFiniteFeature { bar } => write!(f, "{bar}번째 봉의 특징 값에 유한하지 않은 수가 있습니다."),
            Self::BarRangeOutOfBounds { start_bar, end_bar, len } => {
                write!(f, "봉 구간({start_bar}..={end_bar})이 길이 {len} 범위를 벗어났습니다.")
            }
            Self::InsufficientHistory { end_bar } => {
                write!(f, "{end_bar}번째 봉은 이평선 또는 직전 변동폭 이력이 부족해 기준으로 쓸 수 없습니다.")
            }
            Self::InvalidScoringConfig(reason) => write!(f, "점수 설정이 올바르지 않습니다: {reason}"),
            Self::InvalidCellRange { start, end } => {
                write!(f, "달력 칸 범위({start}..={end})의 시작이 끝보다 큽니다.")
            }
            Self::InvalidStockIndex { stock_index, stock_count } => {
                write!(f, "종목 인덱스({stock_index})가 전체 종목 수({stock_count}) 범위를 벗어났습니다.")
            }
            Self::Cancelled => write!(f, "패턴 검색을 취소했습니다."),
        }
    }
}

impl std::error::Error for PatternError {}
