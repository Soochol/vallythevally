use crate::types::{
    ATR_PERIOD, Alignment, BarPosition, CONVERGENCE_THRESHOLD, PatternError, Slope, VMA_PERIOD,
};

#[derive(Debug, Clone, Copy)]
pub struct BarColumns<'a> {
    cells: &'a [u32],
    open: &'a [f64],
    high: &'a [f64],
    low: &'a [f64],
    close: &'a [f64],
    volume: &'a [f64],
}

impl<'a> BarColumns<'a> {
    pub fn new(
        cells: &'a [u32],
        open: &'a [f64],
        high: &'a [f64],
        low: &'a [f64],
        close: &'a [f64],
        volume: &'a [f64],
    ) -> Result<Self, PatternError> {
        let len = cells.len();
        if open.len() != len
            || high.len() != len
            || low.len() != len
            || close.len() != len
            || volume.len() != len
        {
            return Err(PatternError::ColumnLengthMismatch);
        }
        for i in 0..len {
            if i > 0 && cells[i] <= cells[i - 1] {
                return Err(PatternError::NonAscendingCells {
                    bar: i,
                    prev: cells[i - 1],
                    curr: cells[i],
                });
            }
            let o = open[i];
            let h = high[i];
            let l = low[i];
            let c = close[i];
            if !o.is_finite()
                || !h.is_finite()
                || !l.is_finite()
                || !c.is_finite()
                || o <= 0.0
                || h <= 0.0
                || l <= 0.0
                || c <= 0.0
                || l > o.min(c)
                || h < o.max(c)
            {
                return Err(PatternError::InvalidOhlc { bar: i });
            }
            let v = volume[i];
            if !v.is_finite() || v < 0.0 {
                return Err(PatternError::InvalidVolume { bar: i });
            }
        }
        Ok(Self { cells, open, high, low, close, volume })
    }

    pub fn len(&self) -> usize {
        self.cells.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cells.is_empty()
    }

    pub fn cells(&self) -> &'a [u32] {
        self.cells
    }

    pub fn open(&self) -> &'a [f64] {
        self.open
    }

    pub fn high(&self) -> &'a [f64] {
        self.high
    }

    pub fn low(&self) -> &'a [f64] {
        self.low
    }

    pub fn close(&self) -> &'a [f64] {
        self.close
    }

    pub fn volume(&self) -> &'a [f64] {
        self.volume
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SeriesIndicators {
    pub ma5: Vec<f64>,
    pub ma20: Vec<f64>,
    pub ma60: Vec<f64>,
    pub ma120: Vec<f64>,
    pub atr20: Vec<f64>,
    pub vma20: Vec<f64>,
}

#[inline]
fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let v = s - a;
    let e = (a - (s - v)) + (b - v);
    (s, e)
}

#[inline]
fn dd_add_scalar(acc: (f64, f64), x: f64) -> (f64, f64) {
    let (s, e) = two_sum(acc.0, x);
    let lo = acc.1 + e;
    two_sum(s, lo)
}

#[inline]
fn dd_sum_value(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (s, e) = two_sum(a.0, b.0);
    s + (e + a.1 + b.1)
}

fn scaled_window_mean(window: &[f64]) -> f64 {
    let min_val = window.iter().copied().fold(f64::INFINITY, f64::min);
    let denom = window.len() as f64;
    let mut acc = (0.0, 0.0);
    for &x in window {
        let half_diff = (x - min_val) * 0.5;
        acc = dd_add_scalar(acc, half_diff / denom);
    }
    let mean = min_val + (acc.0 + acc.1) * 2.0;
    if mean.is_finite() { mean } else { f64::MAX }
}

fn compute_sma(values: &[f64], period: usize) -> Vec<f64> {
    let n = values.len();
    let mut out = vec![f64::NAN; n];
    if period == 0 || n < period {
        return out;
    }
    let denom = period as f64;
    let mut prev_suffix = vec![(0.0, 0.0); period];

    let mut block_start = 0usize;
    while block_start < n {
        let block_end = (block_start + period).min(n);
        let mut pref = (0.0, 0.0);
        for (offset, &val) in values[block_start..block_end].iter().enumerate() {
            let i = block_start + offset;
            pref = dd_add_scalar(pref, val);
            if offset + 1 == period {
                let sum = pref.0 + pref.1;
                out[i] = if sum.is_finite() {
                    sum / denom
                } else {
                    scaled_window_mean(&values[(i + 1 - period)..=i])
                };
            } else if block_start > 0 {
                let sum = dd_sum_value(prev_suffix[offset + 1], pref);
                out[i] = if sum.is_finite() {
                    sum / denom
                } else {
                    scaled_window_mean(&values[(i + 1 - period)..=i])
                };
            }
        }
        if block_end < n {
            let mut suff = (0.0, 0.0);
            for offset in (0..period).rev() {
                suff = dd_add_scalar(suff, values[block_start + offset]);
                prev_suffix[offset] = suff;
            }
        }
        block_start = block_end;
    }
    out
}

pub fn compute_series_indicators(bars: &BarColumns<'_>) -> SeriesIndicators {
    let n = bars.len();
    let close = bars.close();
    let high = bars.high();
    let low = bars.low();
    let volume = bars.volume();

    let ma5 = compute_sma(close, 5);
    let ma20 = compute_sma(close, 20);
    let ma60 = compute_sma(close, 60);
    let ma120 = compute_sma(close, 120);

    let mut tr = Vec::with_capacity(n);
    for k in 0..n {
        let range = if k == 0 {
            high[0] - low[0]
        } else {
            high[k].max(close[k - 1]) - low[k].min(close[k - 1])
        };
        tr.push(range);
    }
    let atr20 = compute_sma(&tr, ATR_PERIOD);
    let vma20 = compute_sma(volume, VMA_PERIOD);

    SeriesIndicators { ma5, ma20, ma60, ma120, atr20, vma20 }
}

pub fn classify_alignment(ma5: f64, ma20: f64, ma60: f64, ma120: Option<f64>) -> Alignment {
    let hi = ma5.max(ma20).max(ma60);
    let lo = ma5.min(ma20).min(ma60);
    if lo > 0.0 && (hi - lo) / lo < CONVERGENCE_THRESHOLD {
        return Alignment::Converging;
    }
    if ma5 > ma20 && ma20 > ma60 {
        return if ma120.is_some_and(|m| ma60 > m) {
            Alignment::FullBullish
        } else {
            Alignment::ShortBullish
        };
    }
    if ma5 < ma20 && ma20 < ma60 {
        return Alignment::Bearish;
    }
    Alignment::Mixed
}

pub fn classify_slope(curr: f64, prev5: f64, threshold: f64) -> Slope {
    if !curr.is_finite() || !prev5.is_finite() || prev5 <= 0.0 {
        return Slope::Flat;
    }
    let ratio = (curr - prev5) / prev5;
    if ratio > threshold {
        Slope::Up
    } else if ratio < -threshold {
        Slope::Down
    } else {
        Slope::Flat
    }
}

pub fn classify_bar_position(
    open: f64,
    low: f64,
    close: f64,
    ma5: f64,
    ma20: f64,
    ma60: f64,
) -> BarPosition {
    let top = open.max(close);
    let bot = open.min(close);
    if low <= ma60 && ma60 < bot {
        BarPosition::Support60
    } else if bot < ma20 && ma20 < top {
        BarPosition::Cross20
    } else if low <= ma20 && ma20 < bot {
        BarPosition::Support20
    } else if bot < ma5 && ma5 < top && close > ma20 {
        BarPosition::Cross5
    } else if close > ma5 && close > ma20 {
        BarPosition::Above5
    } else if ma5.min(ma20) <= close && close <= ma5.max(ma20) {
        BarPosition::Between5And20
    } else if ma20.min(ma60) <= close && close <= ma20.max(ma60) {
        BarPosition::Between20And60
    } else {
        BarPosition::Below60
    }
}
