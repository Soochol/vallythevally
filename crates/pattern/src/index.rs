use std::mem::size_of;

use crate::indicators::{
    BarColumns, classify_alignment, classify_bar_position, classify_slope,
    compute_series_indicators,
};
use crate::types::{
    ATR_PERIOD, Alignment, BarFeatures, BarPosition, CandleDirection, MA_DIST_CLAMP,
    MAX_WINDOW_BARS, MIN_FRAME_BARS, MIN_WINDOW_BARS, PatternError, PatternRef, ReferenceLocation,
    SLOPE20_THRESHOLD, SLOPE60_THRESHOLD, Slope, TrendFrame, VOL_SPIKE_THRESHOLD,
};

pub(crate) const ALIGNMENT_MASK: u16 = 0x0007;
pub(crate) const SLOPE20_SHIFT: u16 = 3;
pub(crate) const SLOPE20_MASK: u16 = 0x0018;
pub(crate) const SLOPE60_SHIFT: u16 = 5;
pub(crate) const SLOPE60_MASK: u16 = 0x0060;
pub(crate) const POSITION_SHIFT: u16 = 7;
pub(crate) const POSITION_MASK: u16 = 0x0380;
pub(crate) const VALID_FRAME_BIT: u16 = 0x0400;
pub(crate) const VOL_SPIKE_BIT: u16 = 0x0800;
pub(crate) const VALID_RUN_SHIFT: u16 = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PackedFrame(u16);

impl PackedFrame {
    pub(crate) fn pack(
        frame: Option<TrendFrame>,
        vol_spike: bool,
        valid_run: u8,
    ) -> Self {
        let mut bits = (valid_run.min(MAX_WINDOW_BARS as u8) as u16) << VALID_RUN_SHIFT;
        if vol_spike {
            bits |= VOL_SPIKE_BIT;
        }
        if let Some(f) = frame {
            bits |= VALID_FRAME_BIT;
            bits |= encode_alignment(f.alignment);
            bits |= encode_slope(f.slope20) << SLOPE20_SHIFT;
            bits |= encode_slope(f.slope60) << SLOPE60_SHIFT;
            bits |= encode_position(f.position) << POSITION_SHIFT;
        }
        Self(bits)
    }

    #[inline]
    pub(crate) fn raw(self) -> u16 {
        self.0
    }

    #[inline]
    pub(crate) fn is_valid_frame(self) -> bool {
        (self.0 & VALID_FRAME_BIT) != 0
    }

    #[inline]
    pub(crate) fn vol_spike(self) -> bool {
        (self.0 & VOL_SPIKE_BIT) != 0
    }

    #[inline]
    pub(crate) fn valid_run(self) -> u8 {
        (self.0 >> VALID_RUN_SHIFT) as u8
    }

    #[inline]
    pub(crate) fn unpack_frame(self) -> Option<TrendFrame> {
        if !self.is_valid_frame() {
            return None;
        }
        Some(TrendFrame {
            alignment: decode_alignment(self.0 & ALIGNMENT_MASK),
            slope20: decode_slope((self.0 & SLOPE20_MASK) >> SLOPE20_SHIFT),
            slope60: decode_slope((self.0 & SLOPE60_MASK) >> SLOPE60_SHIFT),
            position: decode_position((self.0 & POSITION_MASK) >> POSITION_SHIFT),
        })
    }
}

#[inline]
pub(crate) fn encode_alignment(alignment: Alignment) -> u16 {
    alignment as u16
}

#[inline]
fn decode_alignment(bits: u16) -> Alignment {
    match bits {
        0 => Alignment::Converging,
        1 => Alignment::FullBullish,
        2 => Alignment::ShortBullish,
        3 => Alignment::Bearish,
        _ => Alignment::Mixed,
    }
}

#[inline]
pub(crate) fn encode_slope(slope: Slope) -> u16 {
    match slope {
        Slope::Down => 0,
        Slope::Flat => 1,
        Slope::Up => 2,
    }
}

#[inline]
fn decode_slope(bits: u16) -> Slope {
    match bits {
        0 => Slope::Down,
        2 => Slope::Up,
        _ => Slope::Flat,
    }
}

#[inline]
pub(crate) fn encode_position(position: BarPosition) -> u16 {
    position as u16
}

#[inline]
fn decode_position(bits: u16) -> BarPosition {
    match bits {
        0 => BarPosition::Support60,
        1 => BarPosition::Cross20,
        2 => BarPosition::Support20,
        3 => BarPosition::Cross5,
        4 => BarPosition::Above5,
        5 => BarPosition::Between5And20,
        6 => BarPosition::Between20And60,
        _ => BarPosition::Below60,
    }
}

#[inline]
pub(crate) fn encode_dir(dir: CandleDirection) -> u32 {
    match dir {
        CandleDirection::Down => 0,
        CandleDirection::Flat => 1,
        CandleDirection::Up => 2,
    }
}

#[inline]
pub(crate) fn decode_dir(bits: u32) -> CandleDirection {
    match bits & 0b11 {
        0 => CandleDirection::Down,
        2 => CandleDirection::Up,
        _ => CandleDirection::Flat,
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct CompactFeatures {
    pub(crate) body: f32,
    pub(crate) upper_tail: f32,
    pub(crate) lower_tail: f32,
    pub(crate) gap: f32,
    pub(crate) vol_ratio: f32,
    pub(crate) ma5_dist: f32,
    pub(crate) ma20_dist: f32,
}

impl CompactFeatures {
    #[inline]
    fn all_finite(self) -> bool {
        self.body.is_finite()
            && self.upper_tail.is_finite()
            && self.lower_tail.is_finite()
            && self.gap.is_finite()
            && self.vol_ratio.is_finite()
            && self.ma5_dist.is_finite()
            && self.ma20_dist.is_finite()
    }
}

#[derive(Debug, Clone)]
pub struct StockSeries {
    cells: Vec<u32>,
    packed_frames: Vec<PackedFrame>,
    dir_windows: Vec<u32>,
    features: Vec<CompactFeatures>,
}

impl StockSeries {
    pub fn from_bars(bars: &BarColumns<'_>) -> Self {
        let n = bars.len();
        let ind = compute_series_indicators(bars);
        let cells_src = bars.cells();
        let open = bars.open();
        let high = bars.high();
        let low = bars.low();
        let close = bars.close();
        let volume = bars.volume();

        let mut cells = Vec::with_capacity(n);
        let mut packed_frames = Vec::with_capacity(n);
        let mut dir_windows = Vec::with_capacity(n);
        let mut features = Vec::with_capacity(n);

        let clamp_limit = MA_DIST_CLAMP as f64;
        let mut prev_dir_window = 0u32;
        let mut run = 0u8;

        for k in 0..n {
            cells.push(cells_src[k]);

            let o = open[k];
            let h = high[k];
            let l = low[k];
            let c = close[k];

            let dir = if c > o {
                CandleDirection::Up
            } else if c < o {
                CandleDirection::Down
            } else {
                CandleDirection::Flat
            };
            let dir_window = (prev_dir_window << 2) | encode_dir(dir);
            dir_windows.push(dir_window);
            prev_dir_window = dir_window;

            let contiguous = k >= ATR_PERIOD && cells_src[k] - cells_src[k - 1] == 1;
            let atr_prev = if k >= ATR_PERIOD { ind.atr20[k - 1] } else { f64::NAN };
            let valid_feat = contiguous && atr_prev.is_finite() && atr_prev > 0.0;

            let (feat, vol_spike) = if valid_feat {
                let top = o.max(c);
                let bot = o.min(c);
                let vma_prev = ind.vma20[k - 1];
                let vol_ratio = if vma_prev.is_finite() && vma_prev > 0.0 && volume[k] > 0.0 {
                    let q = volume[k] / vma_prev;
                    let ratio = if q.is_finite() && q > 0.0 {
                        q.log2()
                    } else {
                        volume[k].log2() - vma_prev.log2()
                    };
                    if ratio.is_finite() { ratio as f32 } else { 0.0 }
                } else {
                    0.0
                };
                let ma5_dist = ((c - ind.ma5[k]) / atr_prev).clamp(-clamp_limit, clamp_limit) as f32;
                let ma20_dist = ((c - ind.ma20[k]) / atr_prev).clamp(-clamp_limit, clamp_limit) as f32;
                let compact = CompactFeatures {
                    body: ((c - o) / atr_prev) as f32,
                    upper_tail: ((h - top) / atr_prev) as f32,
                    lower_tail: ((bot - l) / atr_prev) as f32,
                    gap: ((o - close[k - 1]) / atr_prev) as f32,
                    vol_ratio,
                    ma5_dist,
                    ma20_dist,
                };
                if compact.all_finite() {
                    run = run.saturating_add(1).min(MAX_WINDOW_BARS as u8);
                    (compact, vol_ratio >= VOL_SPIKE_THRESHOLD)
                } else {
                    run = 0;
                    (CompactFeatures::default(), false)
                }
            } else {
                run = 0;
                (CompactFeatures::default(), false)
            };
            features.push(feat);

            let frame = if k + 1 >= MIN_FRAME_BARS {
                let ma5 = ind.ma5[k];
                let ma20 = ind.ma20[k];
                let ma60 = ind.ma60[k];
                let ma20_prev5 = ind.ma20[k - 5];
                let ma60_prev5 = ind.ma60[k - 5];
                if ma5.is_finite()
                    && ma5 > 0.0
                    && ma20.is_finite()
                    && ma20 > 0.0
                    && ma60.is_finite()
                    && ma60 > 0.0
                    && ma20_prev5.is_finite()
                    && ma20_prev5 > 0.0
                    && ma60_prev5.is_finite()
                    && ma60_prev5 > 0.0
                {
                    let ma120 = (ind.ma120[k].is_finite() && ind.ma120[k] > 0.0)
                        .then_some(ind.ma120[k]);
                    Some(TrendFrame {
                        alignment: classify_alignment(ma5, ma20, ma60, ma120),
                        slope20: classify_slope(ma20, ma20_prev5, SLOPE20_THRESHOLD),
                        slope60: classify_slope(ma60, ma60_prev5, SLOPE60_THRESHOLD),
                        position: classify_bar_position(o, l, c, ma5, ma20, ma60),
                    })
                } else {
                    None
                }
            } else {
                None
            };

            packed_frames.push(PackedFrame::pack(frame, vol_spike, run));
        }

        Self { cells, packed_frames, dir_windows, features }
    }

    pub fn len(&self) -> usize {
        self.cells.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cells.is_empty()
    }

    pub fn cells(&self) -> &[u32] {
        &self.cells
    }

    pub fn bar_features(&self, bar: usize) -> Option<BarFeatures> {
        if bar >= self.len() || self.valid_run(bar) == 0 {
            return None;
        }
        let f = self.features[bar];
        Some(BarFeatures {
            body: f.body,
            upper_tail: f.upper_tail,
            lower_tail: f.lower_tail,
            gap: f.gap,
            vol_ratio: f.vol_ratio,
            ma5_dist: f.ma5_dist,
            ma20_dist: f.ma20_dist,
            dir: decode_dir(self.dir_windows[bar]),
        })
    }

    pub fn trend_frame(&self, bar: usize) -> Option<TrendFrame> {
        self.packed_frames.get(bar).and_then(|p| p.unpack_frame())
    }

    pub fn valid_run(&self, bar: usize) -> u8 {
        self.packed_frames.get(bar).map_or(0, |p| p.valid_run())
    }

    pub fn extract_ref(
        &self,
        stock_index: usize,
        start_bar: usize,
        end_bar: usize,
    ) -> Result<PatternRef, PatternError> {
        if start_bar > end_bar || end_bar >= self.len() {
            return Err(PatternError::BarRangeOutOfBounds {
                start_bar,
                end_bar,
                len: self.len(),
            });
        }
        let len = end_bar - start_bar + 1;
        if !(MIN_WINDOW_BARS..=MAX_WINDOW_BARS).contains(&len) {
            return Err(PatternError::InvalidWindowLength { len });
        }
        let Some(frame) = self.trend_frame(end_bar) else {
            return Err(PatternError::InsufficientHistory { end_bar });
        };
        if (self.valid_run(end_bar) as usize) < len {
            return Err(PatternError::InsufficientHistory { end_bar });
        }
        let mut bars = Vec::with_capacity(len);
        for bar in start_bar..=end_bar {
            let Some(feat) = self.bar_features(bar) else {
                return Err(PatternError::InsufficientHistory { end_bar });
            };
            bars.push(feat);
        }
        PatternRef::from_features(bars, frame, Some(ReferenceLocation { stock_index, end_bar }))
    }

    pub fn memory_bytes(&self) -> usize {
        size_of::<Self>() + self.heap_bytes()
    }

    fn heap_bytes(&self) -> usize {
        self.cells.capacity() * size_of::<u32>()
            + self.packed_frames.capacity() * size_of::<PackedFrame>()
            + self.dir_windows.capacity() * size_of::<u32>()
            + self.features.capacity() * size_of::<CompactFeatures>()
    }

    #[inline]
    pub(crate) fn packed_frames(&self) -> &[PackedFrame] {
        &self.packed_frames
    }

    #[inline]
    pub(crate) fn dir_windows(&self) -> &[u32] {
        &self.dir_windows
    }

    #[inline]
    pub(crate) fn features(&self) -> &[CompactFeatures] {
        &self.features
    }
}

#[derive(Debug, Clone)]
pub struct PatternIndex {
    stocks: Vec<StockSeries>,
}

impl PatternIndex {
    pub fn new(stocks: Vec<StockSeries>) -> Self {
        Self { stocks }
    }

    pub fn stocks(&self) -> &[StockSeries] {
        &self.stocks
    }

    pub fn stock(&self, index: usize) -> Option<&StockSeries> {
        self.stocks.get(index)
    }

    pub fn total_bars(&self) -> usize {
        self.stocks.iter().map(StockSeries::len).sum()
    }

    pub fn memory_bytes(&self) -> usize {
        size_of::<Self>()
            + self.stocks.capacity() * size_of::<StockSeries>()
            + self.stocks.iter().map(StockSeries::heap_bytes).sum::<usize>()
    }
}
