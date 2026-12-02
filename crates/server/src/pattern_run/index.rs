use domain::{KstDate, Period};
use pattern::{BarColumns, PatternIndex, SeriesIndicators, StockSeries, compute_series_indicators};

use super::dto::PatternBar;
use super::{CONTEXT_BARS, INDEX_BUILD_MAX_THREADS, INDEX_BUILD_PARALLEL_MIN_STOCKS};
use crate::api::BarField;
use crate::screener::memory::{Edition, PeriodBars};

pub(super) struct StockOhlcvColumns {
    pub open: Vec<f64>,
    pub high: Vec<f64>,
    pub low: Vec<f64>,
    pub close: Vec<f64>,
    pub volume_f64: Vec<f64>,
    pub volume_u64: Vec<u64>,
}

impl StockOhlcvColumns {
    pub(super) fn new() -> Self {
        Self {
            open: Vec::new(),
            high: Vec::new(),
            low: Vec::new(),
            close: Vec::new(),
            volume_f64: Vec::new(),
            volume_u64: Vec::new(),
        }
    }

    pub(super) fn load<'a>(&mut self, daily: &'a PeriodBars, stock: usize) -> &'a [u32] {
        let range = daily.range(stock);
        let len = range.len();
        self.open.clear();
        self.high.clear();
        self.low.clear();
        self.close.clear();
        self.volume_f64.clear();
        self.volume_u64.clear();
        self.open.reserve(len);
        self.high.reserve(len);
        self.low.reserve(len);
        self.close.reserve(len);
        self.volume_f64.reserve(len);
        self.volume_u64.reserve(len);
        let col_open = daily.column(BarField::Open);
        let col_high = daily.column(BarField::High);
        let col_low = daily.column(BarField::Low);
        let col_close = daily.column(BarField::Close);
        let col_volume = daily.column(BarField::Volume);
        for at in range.clone() {
            self.open.push(col_open.at(at) as f64 / 100.0);
            self.high.push(col_high.at(at) as f64 / 100.0);
            self.low.push(col_low.at(at) as f64 / 100.0);
            self.close.push(col_close.at(at) as f64 / 100.0);
            let vol = u64::try_from(col_volume.at(at)).unwrap_or(u64::MAX);
            self.volume_u64.push(vol);
            self.volume_f64.push(vol as f64);
        }
        daily.cells(range)
    }

    fn as_bar_columns<'a>(&'a self, cells: &'a [u32]) -> Result<BarColumns<'a>, pattern::PatternError> {
        BarColumns::new(cells, &self.open, &self.high, &self.low, &self.close, &self.volume_f64)
    }
}

fn empty_stock_series() -> StockSeries {
    let cols = BarColumns::new(&[], &[], &[], &[], &[], &[]).expect("빈 봉 열은 언제나 유효하다");
    StockSeries::from_bars(&cols)
}

fn build_stock_series(daily: &PeriodBars, stock: usize, scratch: &mut StockOhlcvColumns) -> StockSeries {
    let cells = scratch.load(daily, stock);
    match scratch.as_bar_columns(cells) {
        Ok(cols) => StockSeries::from_bars(&cols),
        Err(error) => {
            tracing::warn!(stock, %error, "유효하지 않은 일봉이 있어 패턴 인덱스에서 건너뜁니다");
            empty_stock_series()
        }
    }
}

pub(super) fn build_index(edition: &Edition) -> PatternIndex {
    let stock_count = edition.stock_count();
    let Some(daily) = edition.period_bars(Period::Day) else {
        return PatternIndex::new(Vec::new());
    };
    let threads = std::thread::available_parallelism()
        .map(std::num::NonZeroUsize::get)
        .unwrap_or(1)
        .clamp(1, INDEX_BUILD_MAX_THREADS);

    if threads <= 1 || stock_count < INDEX_BUILD_PARALLEL_MIN_STOCKS {
        let mut scratch = StockOhlcvColumns::new();
        let stocks = (0..stock_count).map(|s| build_stock_series(daily, s, &mut scratch)).collect();
        return PatternIndex::new(stocks);
    }

    let chunk_size = stock_count.div_ceil(threads);
    let chunks: Vec<Vec<StockSeries>> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(threads);
        let mut start = 0;
        while start < stock_count {
            let end = (start + chunk_size).min(stock_count);
            handles.push(scope.spawn(move || {
                let mut scratch = StockOhlcvColumns::new();
                (start..end).map(|s| build_stock_series(daily, s, &mut scratch)).collect::<Vec<_>>()
            }));
            start = end;
        }
        handles.into_iter().map(|h| h.join().expect("인덱스 생성 스레드")).collect()
    });

    let mut stocks = Vec::with_capacity(stock_count);
    for chunk in chunks {
        stocks.extend(chunk);
    }
    PatternIndex::new(stocks)
}

fn finite(v: f64) -> Option<f64> {
    v.is_finite().then_some(v)
}

pub(super) struct StockBarIndicators {
    cells: Vec<u32>,
    columns: StockOhlcvColumns,
    indicators: SeriesIndicators,
}

impl StockBarIndicators {
    pub(super) fn compute(daily: &PeriodBars, stock: usize) -> Option<Self> {
        let mut columns = StockOhlcvColumns::new();
        let cells = columns.load(daily, stock).to_vec();
        let cols = columns.as_bar_columns(&cells).ok()?;
        let indicators = compute_series_indicators(&cols);
        Some(Self { cells, columns, indicators })
    }

    pub(super) fn slice(&self, calendar: &[KstDate], start_bar: usize, end_bar: usize) -> (Vec<PatternBar>, u32) {
        if start_bar > end_bar || end_bar >= self.cells.len() {
            return (Vec::new(), 0);
        }
        let slice_start = start_bar.saturating_sub(CONTEXT_BARS);
        let mut bars = Vec::with_capacity(end_bar - slice_start + 1);
        for i in slice_start..=end_bar {
            bars.push(PatternBar {
                date: crate::api::KstDate(calendar[self.cells[i] as usize]),
                open: self.columns.open[i],
                high: self.columns.high[i],
                low: self.columns.low[i],
                close: self.columns.close[i],
                volume: self.columns.volume_u64[i],
                ma5: finite(self.indicators.ma5[i]),
                ma20: finite(self.indicators.ma20[i]),
                ma60: finite(self.indicators.ma60[i]),
                atr20: finite(self.indicators.atr20[i]),
                vma20: finite(self.indicators.vma20[i]),
            });
        }
        (bars, (start_bar - slice_start) as u32)
    }
}
