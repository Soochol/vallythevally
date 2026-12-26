use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};

use domain::{KstDate, Period};

use super::format::DataKind;
use super::minute::{MinuteBar, MinuteInstrument, MinuteVenue};

pub const CLOSED_MINUTE_FORMAT_VERSION: u32 = 1;

const MAGIC: [u8; 4] = *b"VMB1";
const HEADER_LEN: usize = 32;
const VOLUME_WIDTH_NARROW: u8 = 4;
const VOLUME_WIDTH_WIDE: u8 = 8;
const MINUTES_PER_DAY: u16 = 1440;
pub const KRX_REGULAR_OPEN_MINUTE: u16 = 9 * 60;
pub const KRX_REGULAR_CONTINUOUS_END_MINUTE: u16 = 15 * 60 + 19;
pub const KRX_REGULAR_CLOSE_MINUTE: u16 = 15 * 60 + 30;
const FIXED_COLUMNS_PER_BAR_BYTES: usize = 2 + 4 + 4 + 4 + 4 + 8;

pub const fn is_krx_regular_minute(minute: u16) -> bool {
    (minute >= KRX_REGULAR_OPEN_MINUTE && minute <= KRX_REGULAR_CONTINUOUS_END_MINUTE) || minute == KRX_REGULAR_CLOSE_MINUTE
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ClosedMinutePeriod {
    M1,
    M3,
    M5,
    M10,
    M15,
    M30,
    M60,
}

impl ClosedMinutePeriod {
    pub const ALL: [ClosedMinutePeriod; 7] = [
        ClosedMinutePeriod::M1,
        ClosedMinutePeriod::M3,
        ClosedMinutePeriod::M5,
        ClosedMinutePeriod::M10,
        ClosedMinutePeriod::M15,
        ClosedMinutePeriod::M30,
        ClosedMinutePeriod::M60,
    ];

    pub const MAX_RETAIN_DAYS: usize = 111;

    pub const fn minutes(self) -> u16 {
        match self {
            ClosedMinutePeriod::M1 => 1,
            ClosedMinutePeriod::M3 => 3,
            ClosedMinutePeriod::M5 => 5,
            ClosedMinutePeriod::M10 => 10,
            ClosedMinutePeriod::M15 => 15,
            ClosedMinutePeriod::M30 => 30,
            ClosedMinutePeriod::M60 => 60,
        }
    }

    pub const fn file_stem(self) -> &'static str {
        match self {
            ClosedMinutePeriod::M1 => "1m",
            ClosedMinutePeriod::M3 => "3m",
            ClosedMinutePeriod::M5 => "5m",
            ClosedMinutePeriod::M10 => "10m",
            ClosedMinutePeriod::M15 => "15m",
            ClosedMinutePeriod::M30 => "30m",
            ClosedMinutePeriod::M60 => "60m",
        }
    }

    pub const fn file_name(self) -> &'static str {
        match self {
            ClosedMinutePeriod::M1 => "1m.bin",
            ClosedMinutePeriod::M3 => "3m.bin",
            ClosedMinutePeriod::M5 => "5m.bin",
            ClosedMinutePeriod::M10 => "10m.bin",
            ClosedMinutePeriod::M15 => "15m.bin",
            ClosedMinutePeriod::M30 => "30m.bin",
            ClosedMinutePeriod::M60 => "60m.bin",
        }
    }

    pub const fn retain_days(self) -> usize {
        match self {
            ClosedMinutePeriod::M1 => 2,
            ClosedMinutePeriod::M3 => 6,
            ClosedMinutePeriod::M5 => 10,
            ClosedMinutePeriod::M10 => 20,
            ClosedMinutePeriod::M15 => 29,
            ClosedMinutePeriod::M30 => 56,
            ClosedMinutePeriod::M60 => 111,
        }
    }

    pub const fn approx_bars(self) -> usize {
        match self {
            ClosedMinutePeriod::M1 => 762,
            ClosedMinutePeriod::M3 => 768,
            ClosedMinutePeriod::M5 => 770,
            ClosedMinutePeriod::M10 => 780,
            ClosedMinutePeriod::M15 => 783,
            ClosedMinutePeriod::M30 => 784,
            ClosedMinutePeriod::M60 => 777,
        }
    }

    pub const fn from_minutes(minutes: u16) -> Option<ClosedMinutePeriod> {
        match minutes {
            1 => Some(ClosedMinutePeriod::M1),
            3 => Some(ClosedMinutePeriod::M3),
            5 => Some(ClosedMinutePeriod::M5),
            10 => Some(ClosedMinutePeriod::M10),
            15 => Some(ClosedMinutePeriod::M15),
            30 => Some(ClosedMinutePeriod::M30),
            60 => Some(ClosedMinutePeriod::M60),
            _ => None,
        }
    }

    pub const fn from_domain(period: Period) -> Option<ClosedMinutePeriod> {
        match period {
            Period::M1 => Some(ClosedMinutePeriod::M1),
            Period::M3 => Some(ClosedMinutePeriod::M3),
            Period::M5 => Some(ClosedMinutePeriod::M5),
            Period::M10 => Some(ClosedMinutePeriod::M10),
            Period::M15 => Some(ClosedMinutePeriod::M15),
            Period::M30 => Some(ClosedMinutePeriod::M30),
            Period::M60 => Some(ClosedMinutePeriod::M60),
            Period::M120 | Period::M240 | Period::Day | Period::Week | Period::Month | Period::Quarter | Period::Year => None,
        }
    }

    pub const fn to_domain(self) -> Period {
        match self {
            ClosedMinutePeriod::M1 => Period::M1,
            ClosedMinutePeriod::M3 => Period::M3,
            ClosedMinutePeriod::M5 => Period::M5,
            ClosedMinutePeriod::M10 => Period::M10,
            ClosedMinutePeriod::M15 => Period::M15,
            ClosedMinutePeriod::M30 => Period::M30,
            ClosedMinutePeriod::M60 => Period::M60,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClosedVolume {
    Narrow(Vec<u32>),
    Wide(Vec<u64>),
}

impl ClosedVolume {
    pub fn at(&self, index: usize) -> u64 {
        match self {
            ClosedVolume::Narrow(values) => u64::from(values[index]),
            ClosedVolume::Wide(values) => values[index],
        }
    }

    pub fn len(&self) -> usize {
        match self {
            ClosedVolume::Narrow(values) => values.len(),
            ClosedVolume::Wide(values) => values.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClosedBar {
    pub minute: u16,
    pub open: u32,
    pub high: u32,
    pub low: u32,
    pub close: u32,
    pub volume: u64,
    pub value: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedDayBars {
    pub date: KstDate,
    pub period: ClosedMinutePeriod,
    pub written_at: i64,
    pub symbols: Vec<String>,
    pub offsets: Vec<u32>,
    pub minutes: Vec<u16>,
    pub open: Vec<u32>,
    pub high: Vec<u32>,
    pub low: Vec<u32>,
    pub close: Vec<u32>,
    pub volume: ClosedVolume,
    pub value: Vec<u64>,
}

impl ClosedDayBars {
    pub fn stock_index(&self, symbol: &str) -> Option<usize> {
        self.symbols.binary_search_by(|existing| existing.as_str().cmp(symbol)).ok()
    }

    pub fn range(&self, stock: usize) -> Range<usize> {
        self.offsets[stock] as usize..self.offsets[stock + 1] as usize
    }

    pub fn bar_count(&self) -> usize {
        self.minutes.len()
    }

    pub fn bar_at(&self, index: usize) -> ClosedBar {
        ClosedBar {
            minute: self.minutes[index],
            open: self.open[index],
            high: self.high[index],
            low: self.low[index],
            close: self.close[index],
            volume: self.volume.at(index),
            value: self.value[index],
        }
    }

    pub fn stock_bars(&self, symbol: &str) -> impl Iterator<Item = ClosedBar> + '_ {
        let range = self.stock_index(symbol).map_or(0..0, |stock| self.range(stock));
        range.map(|index| self.bar_at(index))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedPeriodDays {
    pub period: ClosedMinutePeriod,
    pub days: Vec<ClosedDayBars>,
    pub skipped_corrupt: usize,
}

pub fn closed_root(shared_dir: &Path) -> PathBuf {
    shared_dir.join(DataKind::MinuteClosed.folder())
}

pub fn closed_day_dir(shared_dir: &Path, date: &str) -> PathBuf {
    closed_root(shared_dir).join(date)
}

pub fn closed_period_path(shared_dir: &Path, date: &str, period: ClosedMinutePeriod) -> PathBuf {
    closed_day_dir(shared_dir, date).join(period.file_name())
}

pub fn encode_day(day: &ClosedDayBars) -> Vec<u8> {
    let stock_count = u32::try_from(day.symbols.len()).expect("종목 수가 u32 범위를 넘지 않는다");
    let bar_count = u32::try_from(day.minutes.len()).expect("봉 수가 u32 범위를 넘지 않는다");
    assert_eq!(day.offsets.len(), day.symbols.len() + 1);
    assert_eq!(day.open.len(), day.minutes.len());
    assert_eq!(day.high.len(), day.minutes.len());
    assert_eq!(day.low.len(), day.minutes.len());
    assert_eq!(day.close.len(), day.minutes.len());
    assert_eq!(day.volume.len(), day.minutes.len());
    assert_eq!(day.value.len(), day.minutes.len());

    let volume_width = match &day.volume {
        ClosedVolume::Narrow(_) => VOLUME_WIDTH_NARROW,
        ClosedVolume::Wide(_) => VOLUME_WIDTH_WIDE,
    };
    let symbol_bytes: usize = day.symbols.iter().map(|symbol| 1 + symbol.len()).sum();
    let total_bytes = HEADER_LEN
        + symbol_bytes
        + day.offsets.len() * 4
        + day.minutes.len() * (FIXED_COLUMNS_PER_BAR_BYTES + usize::from(volume_width));

    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&CLOSED_MINUTE_FORMAT_VERSION.to_le_bytes());
    out.extend_from_slice(&date_to_u32(day.date).to_le_bytes());
    out.extend_from_slice(&day.period.minutes().to_le_bytes());
    out.push(volume_width);
    out.push(0);
    out.extend_from_slice(&stock_count.to_le_bytes());
    out.extend_from_slice(&bar_count.to_le_bytes());
    out.extend_from_slice(&day.written_at.to_le_bytes());

    for symbol in &day.symbols {
        let len = u8::try_from(symbol.len()).expect("종목 코드 길이가 255바이트를 넘지 않는다");
        assert!(len > 0);
        out.push(len);
        out.extend_from_slice(symbol.as_bytes());
    }
    for &offset in &day.offsets {
        out.extend_from_slice(&offset.to_le_bytes());
    }
    for &minute in &day.minutes {
        out.extend_from_slice(&minute.to_le_bytes());
    }
    for &price in &day.open {
        out.extend_from_slice(&price.to_le_bytes());
    }
    for &price in &day.high {
        out.extend_from_slice(&price.to_le_bytes());
    }
    for &price in &day.low {
        out.extend_from_slice(&price.to_le_bytes());
    }
    for &price in &day.close {
        out.extend_from_slice(&price.to_le_bytes());
    }
    match &day.volume {
        ClosedVolume::Narrow(values) => {
            for &volume in values {
                out.extend_from_slice(&volume.to_le_bytes());
            }
        }
        ClosedVolume::Wide(values) => {
            for &volume in values {
                out.extend_from_slice(&volume.to_le_bytes());
            }
        }
    }
    for &value in &day.value {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

pub fn decode_day(bytes: &[u8]) -> io::Result<ClosedDayBars> {
    if bytes.len() < HEADER_LEN {
        return Err(invalid_data("닫힌 분봉 머리가 짧습니다"));
    }
    if bytes[0..4] != MAGIC {
        return Err(invalid_data("닫힌 분봉 매직이 다릅니다"));
    }
    let format_version = read_u32(bytes, 4);
    if format_version != CLOSED_MINUTE_FORMAT_VERSION {
        return Err(invalid_data("모르는 닫힌 분봉 형식 버전입니다"));
    }
    let date = date_from_u32(read_u32(bytes, 8)).ok_or_else(|| invalid_data("닫힌 분봉 날짜가 올바르지 않습니다"))?;
    let period = ClosedMinutePeriod::from_minutes(read_u16(bytes, 12))
        .ok_or_else(|| invalid_data("닫힌 분봉 주기가 올바르지 않습니다"))?;
    let volume_width = bytes[14];
    if volume_width != VOLUME_WIDTH_NARROW && volume_width != VOLUME_WIDTH_WIDE {
        return Err(invalid_data("닫힌 분봉 거래량 너비가 올바르지 않습니다"));
    }
    if bytes[15] != 0 {
        return Err(invalid_data("닫힌 분봉 예약 바이트가 0이 아닙니다"));
    }
    let stock_count = read_u32(bytes, 16) as usize;
    let bar_count = read_u32(bytes, 20) as usize;
    let written_at = read_i64(bytes, 24);

    let offsets_count = stock_count.checked_add(1).ok_or_else(|| invalid_data("종목 수가 넘칩니다"))?;
    let offsets_bytes = offsets_count.checked_mul(4).ok_or_else(|| invalid_data("오프셋 크기가 넘칩니다"))?;
    let per_bar_bytes = FIXED_COLUMNS_PER_BAR_BYTES + usize::from(volume_width);
    let columns_bytes = bar_count.checked_mul(per_bar_bytes).ok_or_else(|| invalid_data("봉 크기가 넘칩니다"))?;
    let min_symbol_bytes = stock_count.checked_mul(2).ok_or_else(|| invalid_data("종목 표 크기가 넘칩니다"))?;
    let min_total = HEADER_LEN
        .checked_add(min_symbol_bytes)
        .and_then(|total| total.checked_add(offsets_bytes))
        .and_then(|total| total.checked_add(columns_bytes))
        .ok_or_else(|| invalid_data("닫힌 분봉 크기가 넘칩니다"))?;
    if bytes.len() < min_total {
        return Err(invalid_data("닫힌 분봉 파일이 잘렸습니다"));
    }

    let mut cursor = HEADER_LEN;
    let mut symbols = Vec::with_capacity(stock_count);
    for _ in 0..stock_count {
        if cursor >= bytes.len() {
            return Err(invalid_data("종목 표가 잘렸습니다"));
        }
        let len = usize::from(bytes[cursor]);
        cursor += 1;
        if len == 0 || bytes.len() - cursor < len {
            return Err(invalid_data("종목 코드 길이가 올바르지 않습니다"));
        }
        let symbol = std::str::from_utf8(&bytes[cursor..cursor + len])
            .map_err(|_| invalid_data("종목 코드가 UTF-8이 아닙니다"))?;
        if symbols.last().is_some_and(|prev: &String| prev.as_str() >= symbol) {
            return Err(invalid_data("종목 표가 오름차순이 아니거나 중복입니다"));
        }
        symbols.push(symbol.to_owned());
        cursor += len;
    }

    let expected_remaining = offsets_bytes
        .checked_add(columns_bytes)
        .ok_or_else(|| invalid_data("나머지 크기가 넘칩니다"))?;
    if bytes.len() - cursor != expected_remaining {
        return Err(invalid_data("닫힌 분봉 파일 길이가 맞지 않습니다"));
    }

    let offsets = read_u32_vec(bytes, &mut cursor, offsets_count);
    if offsets[0] != 0 || offsets[stock_count] as usize != bar_count {
        return Err(invalid_data("오프셋 경계가 맞지 않습니다"));
    }
    if offsets.windows(2).any(|pair| pair[0] > pair[1]) {
        return Err(invalid_data("오프셋이 단조 증가하지 않습니다"));
    }

    let minutes = read_u16_vec(bytes, &mut cursor, bar_count);
    let open = read_u32_vec(bytes, &mut cursor, bar_count);
    let high = read_u32_vec(bytes, &mut cursor, bar_count);
    let low = read_u32_vec(bytes, &mut cursor, bar_count);
    let close = read_u32_vec(bytes, &mut cursor, bar_count);
    let volume = if volume_width == VOLUME_WIDTH_NARROW {
        ClosedVolume::Narrow(read_u32_vec(bytes, &mut cursor, bar_count))
    } else {
        ClosedVolume::Wide(read_u64_vec(bytes, &mut cursor, bar_count))
    };
    let value = read_u64_vec(bytes, &mut cursor, bar_count);

    let step = period.minutes();
    for stock in 0..stock_count {
        let start = offsets[stock] as usize;
        let end = offsets[stock + 1] as usize;
        let mut previous: Option<u16> = None;
        for index in start..end {
            let minute = minutes[index];
            if minute >= MINUTES_PER_DAY || !minute.is_multiple_of(step) {
                return Err(invalid_data("닫힌 분봉 시각이 주기에 맞지 않습니다"));
            }
            if previous.is_some_and(|prev| prev >= minute) {
                return Err(invalid_data("닫힌 분봉 시각이 오름차순이 아닙니다"));
            }
            previous = Some(minute);
            let o = open[index];
            let h = high[index];
            let l = low[index];
            let c = close[index];
            if o == 0 || l == 0 || l > o || l > c || h < o || h < c {
                return Err(invalid_data("닫힌 분봉 시고저종이 올바르지 않습니다"));
            }
        }
    }

    Ok(ClosedDayBars { date, period, written_at, symbols, offsets, minutes, open, high, low, close, volume, value })
}

pub fn aggregate_day(
    date: KstDate,
    period: ClosedMinutePeriod,
    bars: &BTreeMap<String, BTreeMap<u16, MinuteBar>>,
    written_at: i64,
) -> ClosedDayBars {
    let step = period.minutes();
    let mut symbols = Vec::new();
    let mut offsets = vec![0u32];
    let mut minutes = Vec::new();
    let mut open = Vec::new();
    let mut high = Vec::new();
    let mut low = Vec::new();
    let mut close = Vec::new();
    let mut volumes: Vec<u64> = Vec::new();
    let mut value = Vec::new();
    let mut wide_volume = false;

    for (symbol, minute_bars) in bars {
        if symbol.is_empty() || symbol.len() > usize::from(u8::MAX) {
            continue;
        }
        let mut stock_bars: Vec<ClosedBar> = Vec::new();
        for (&minute, bar) in minute_bars {
            if bar.instrument != MinuteInstrument::Stock || bar.venue != Some(MinuteVenue::Krx) {
                continue;
            }
            if !is_krx_regular_minute(minute) || !is_krx_regular_minute(bar.minute) {
                continue;
            }
            let Ok(bar_volume) = u64::try_from(bar.volume) else {
                continue;
            };
            if bar_volume == 0 {
                continue;
            }
            let (Some(o), Some(h_raw), Some(l_raw), Some(c)) = (
                price_to_u32(bar.open),
                price_to_u32(bar.high),
                price_to_u32(bar.low),
                price_to_u32(bar.close),
            ) else {
                continue;
            };
            let h = h_raw.max(o).max(c).max(l_raw);
            let l = l_raw.min(o).min(c).min(h_raw);
            let bar_value = u64::try_from(bar.value).unwrap_or(0);
            let bucket = minute - (minute % step);
            match stock_bars.last_mut() {
                Some(current) if current.minute == bucket => {
                    current.high = current.high.max(h);
                    current.low = current.low.min(l);
                    current.close = c;
                    current.volume = current.volume.saturating_add(bar_volume);
                    current.value = current.value.saturating_add(bar_value);
                }
                _ => stock_bars.push(ClosedBar {
                    minute: bucket,
                    open: o,
                    high: h,
                    low: l,
                    close: c,
                    volume: bar_volume,
                    value: bar_value,
                }),
            }
        }
        if stock_bars.is_empty() {
            continue;
        }
        symbols.push(symbol.clone());
        for bar in stock_bars {
            if bar.volume > u64::from(u32::MAX) {
                wide_volume = true;
            }
            minutes.push(bar.minute);
            open.push(bar.open);
            high.push(bar.high);
            low.push(bar.low);
            close.push(bar.close);
            volumes.push(bar.volume);
            value.push(bar.value);
        }
        offsets.push(u32::try_from(minutes.len()).expect("봉 수가 u32 범위를 넘지 않는다"));
    }

    let volume = if wide_volume {
        ClosedVolume::Wide(volumes)
    } else {
        ClosedVolume::Narrow(volumes.into_iter().map(|v| v as u32).collect())
    };

    ClosedDayBars { date, period, written_at, symbols, offsets, minutes, open, high, low, close, volume, value }
}

pub fn available_days(shared_dir: &Path, period: ClosedMinutePeriod) -> io::Result<Vec<KstDate>> {
    let root = closed_root(shared_dir);
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut days = Vec::new();
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        let Some(day) = KstDate::parse_yyyymmdd(name) else { continue };
        if entry.path().join(period.file_name()).is_file() {
            days.push(day);
        }
    }
    days.sort();
    Ok(days)
}

pub fn read_day(shared_dir: &Path, date: KstDate, period: ClosedMinutePeriod) -> io::Result<Option<ClosedDayBars>> {
    let path = closed_period_path(shared_dir, &date.yyyymmdd(), period);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let day = decode_day(&bytes)?;
    if day.date != date || day.period != period {
        return Err(invalid_data("닫힌 분봉 파일의 날짜 또는 주기가 경로와 다릅니다"));
    }
    Ok(Some(day))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClosedDayStamp {
    pub date: KstDate,
    pub written_at: i64,
    pub stock_count: u32,
    pub bar_count: u32,
}

pub fn read_day_stamp(shared_dir: &Path, date: KstDate, period: ClosedMinutePeriod) -> io::Result<Option<ClosedDayStamp>> {
    use std::io::Read;
    let path = closed_period_path(shared_dir, &date.yyyymmdd(), period);
    let mut file = match fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut header = [0u8; HEADER_LEN];
    if let Err(error) = file.read_exact(&mut header) {
        return if error.kind() == io::ErrorKind::UnexpectedEof {
            Err(invalid_data("닫힌 분봉 머리가 짧습니다"))
        } else {
            Err(error)
        };
    }
    if header[0..4] != MAGIC {
        return Err(invalid_data("닫힌 분봉 매직이 다릅니다"));
    }
    if read_u32(&header, 4) != CLOSED_MINUTE_FORMAT_VERSION {
        return Err(invalid_data("모르는 닫힌 분봉 형식 버전입니다"));
    }
    let header_date = date_from_u32(read_u32(&header, 8)).ok_or_else(|| invalid_data("닫힌 분봉 날짜가 올바르지 않습니다"))?;
    let header_period = ClosedMinutePeriod::from_minutes(read_u16(&header, 12))
        .ok_or_else(|| invalid_data("닫힌 분봉 주기가 올바르지 않습니다"))?;
    if header_date != date || header_period != period {
        return Err(invalid_data("닫힌 분봉 파일의 날짜 또는 주기가 경로와 다릅니다"));
    }
    Ok(Some(ClosedDayStamp {
        date: header_date,
        written_at: read_i64(&header, 24),
        stock_count: read_u32(&header, 16),
        bar_count: read_u32(&header, 20),
    }))
}

pub fn period_stamps_before(shared_dir: &Path, period: ClosedMinutePeriod, before: KstDate) -> io::Result<Vec<ClosedDayStamp>> {
    let mut dates = available_days(shared_dir, period)?;
    dates.retain(|day| *day < before);
    let retain = period.retain_days();
    if dates.len() > retain {
        dates = dates.split_off(dates.len() - retain);
    }
    let mut stamps = Vec::with_capacity(dates.len());
    for date in dates {
        if let Ok(Some(stamp)) = read_day_stamp(shared_dir, date, period) {
            stamps.push(stamp);
        }
    }
    Ok(stamps)
}

pub fn read_period(shared_dir: &Path, period: ClosedMinutePeriod) -> io::Result<ClosedPeriodDays> {
    read_period_filtered(shared_dir, period, None)
}

pub fn read_period_before(shared_dir: &Path, period: ClosedMinutePeriod, before: KstDate) -> io::Result<ClosedPeriodDays> {
    read_period_filtered(shared_dir, period, Some(before))
}

fn read_period_filtered(shared_dir: &Path, period: ClosedMinutePeriod, before: Option<KstDate>) -> io::Result<ClosedPeriodDays> {
    let mut dates = available_days(shared_dir, period)?;
    if let Some(limit) = before {
        dates.retain(|day| *day < limit);
    }
    let retain = period.retain_days();
    if dates.len() > retain {
        dates = dates.split_off(dates.len() - retain);
    }
    let mut days = Vec::with_capacity(dates.len());
    let mut skipped_corrupt = 0usize;
    for date in dates {
        match read_day(shared_dir, date, period) {
            Ok(Some(day)) => days.push(day),
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(%error, date = %date.yyyymmdd(), period = period.file_stem(), "깨진 닫힌 분봉 파일을 건너뜁니다");
                skipped_corrupt += 1;
            }
        }
    }
    Ok(ClosedPeriodDays { period, days, skipped_corrupt })
}

fn price_to_u32(price: f64) -> Option<u32> {
    if !price.is_finite() || price <= 0.0 {
        return None;
    }
    let rounded = price.round();
    if rounded < 1.0 || rounded > f64::from(u32::MAX) {
        return None;
    }
    Some(rounded as u32)
}

fn date_to_u32(date: KstDate) -> u32 {
    (date.year() as u32) * 10_000 + u32::from(date.month()) * 100 + u32::from(date.day())
}

fn date_from_u32(raw: u32) -> Option<KstDate> {
    let year = i32::try_from(raw / 10_000).ok()?;
    let month = u8::try_from((raw / 100) % 100).ok()?;
    let day = u8::try_from(raw % 100).ok()?;
    if !(1000..=9999).contains(&year) {
        return None;
    }
    KstDate::new(year, month, day)
}

fn invalid_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_u16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().expect("2바이트 길이 확인됨"))
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().expect("4바이트 길이 확인됨"))
}

fn read_i64(bytes: &[u8], offset: usize) -> i64 {
    i64::from_le_bytes(bytes[offset..offset + 8].try_into().expect("8바이트 길이 확인됨"))
}

fn read_u16_vec(bytes: &[u8], cursor: &mut usize, count: usize) -> Vec<u16> {
    let mut values = Vec::with_capacity(count);
    for _ in 0..count {
        values.push(read_u16(bytes, *cursor));
        *cursor += 2;
    }
    values
}

fn read_u32_vec(bytes: &[u8], cursor: &mut usize, count: usize) -> Vec<u32> {
    let mut values = Vec::with_capacity(count);
    for _ in 0..count {
        values.push(read_u32(bytes, *cursor));
        *cursor += 4;
    }
    values
}

fn read_u64_vec(bytes: &[u8], cursor: &mut usize, count: usize) -> Vec<u64> {
    let mut values = Vec::with_capacity(count);
    for _ in 0..count {
        let value = u64::from_le_bytes(bytes[*cursor..*cursor + 8].try_into().expect("8바이트 길이 확인됨"));
        values.push(value);
        *cursor += 8;
    }
    values
}

#[cfg(test)]
mod tests {
    use domain::KstTime;

    use super::*;
    use crate::SharedData;

    fn krx_bar(symbol: &str, minute: u16, ohlc: [f64; 4], volume: i64, value: i64) -> MinuteBar {
        MinuteBar {
            symbol: symbol.to_owned(),
            instrument: MinuteInstrument::Stock,
            venue: Some(MinuteVenue::Krx),
            minute,
            open: ohlc[0],
            high: ohlc[1],
            low: ohlc[2],
            close: ohlc[3],
            volume,
            value,
            trades: 1,
            first_sec: u32::from(minute) * 60,
            last_sec: u32::from(minute) * 60 + 30,
        }
    }

    fn map_of(bars: Vec<MinuteBar>) -> BTreeMap<String, BTreeMap<u16, MinuteBar>> {
        let mut by_symbol: BTreeMap<String, BTreeMap<u16, MinuteBar>> = BTreeMap::new();
        for bar in bars {
            by_symbol.entry(bar.symbol.clone()).or_default().insert(bar.minute, bar);
        }
        by_symbol
    }

    #[test]
    fn data_kind_and_shared_data_report_minute_closed_as_on_demand() {
        assert_eq!(DataKind::MinuteClosed.folder(), "minute-closed");
        assert_eq!(serde_json::to_string(&DataKind::MinuteClosed).unwrap(), "\"minuteClosed\"");
        assert!(DataKind::ALL.contains(&DataKind::MinuteClosed));
        assert_eq!(DataKind::ALL.len(), 22);
        let shared = SharedData::new();
        shared.enable(PathBuf::from("/tmp/shared"));
        assert!(!shared.is_ready(DataKind::MinuteClosed));
        assert_eq!(shared.error_count(DataKind::MinuteClosed), 0);
        assert_eq!(shared.age_secs(DataKind::MinuteClosed, KstTime::from_unix(1_795_000_000)), None);
    }

    #[test]
    fn retention_table_and_period_conversions_match_spec() {
        let expected = [
            (ClosedMinutePeriod::M1, Period::M1, 1, "1m", "1m.bin", 2, 762),
            (ClosedMinutePeriod::M3, Period::M3, 3, "3m", "3m.bin", 6, 768),
            (ClosedMinutePeriod::M5, Period::M5, 5, "5m", "5m.bin", 10, 770),
            (ClosedMinutePeriod::M10, Period::M10, 10, "10m", "10m.bin", 20, 780),
            (ClosedMinutePeriod::M15, Period::M15, 15, "15m", "15m.bin", 29, 783),
            (ClosedMinutePeriod::M30, Period::M30, 30, "30m", "30m.bin", 56, 784),
            (ClosedMinutePeriod::M60, Period::M60, 60, "60m", "60m.bin", 111, 777),
        ];
        assert_eq!(ClosedMinutePeriod::ALL.len(), expected.len());
        assert_eq!(ClosedMinutePeriod::MAX_RETAIN_DAYS, 111);
        for (period, domain_period, mins, stem, file_name, retain, approx) in expected {
            assert_eq!(period.minutes(), mins);
            assert_eq!(period.file_stem(), stem);
            assert_eq!(period.file_name(), file_name);
            assert_eq!(period.retain_days(), retain);
            assert_eq!(period.approx_bars(), approx);
            assert_eq!(ClosedMinutePeriod::from_minutes(mins), Some(period));
            assert_eq!(ClosedMinutePeriod::from_domain(domain_period), Some(period));
            assert_eq!(period.to_domain(), domain_period);
        }
        assert_eq!(ClosedMinutePeriod::from_minutes(7), None);
        assert_eq!(ClosedMinutePeriod::from_domain(Period::M120), None);
        assert_eq!(ClosedMinutePeriod::from_domain(Period::M240), None);
        assert_eq!(ClosedMinutePeriod::from_domain(Period::Day), None);
        assert_eq!(ClosedMinutePeriod::from_domain(Period::Week), None);
    }

    #[test]
    fn aggregates_krx_only_across_periods_and_preserves_closing_gap_and_single_price() {
        let date = KstDate::new(2026, 11, 23).unwrap();
        let mut nxt = krx_bar("005930", 540, [99999.0, 99999.0, 99999.0, 99999.0], 50, 5_000_000);
        nxt.venue = Some(MinuteVenue::Nxt);
        let mut combined = krx_bar("000660", 540, [10000.0, 10000.0, 10000.0, 10000.0], 10, 100_000);
        combined.venue = Some(MinuteVenue::Combined);
        let index = MinuteBar {
            symbol: "001".to_owned(),
            instrument: MinuteInstrument::Index,
            venue: None,
            minute: 540,
            open: 2650.0,
            high: 2655.0,
            low: 2645.0,
            close: 2652.0,
            volume: 100,
            value: 1_000_000,
            trades: 2,
            first_sec: 32400,
            last_sec: 32450,
        };
        let mut bars = map_of(vec![
            krx_bar("005930", 540, [70000.0, 70500.0, 69800.0, 70200.0], 10, 701_000),
            krx_bar("005930", 541, [70200.0, 71000.0, 70100.0, 70900.0], 20, 1_410_000),
            krx_bar("005930", 542, [70900.0, 70950.0, 69500.0, 69700.0], 5, -500),
            krx_bar("005930", 544, [69700.0, 70000.0, 69600.0, 69900.0], 8, 558_000),
            krx_bar("005930", 545, [69900.0, 70400.0, 69900.0, 70300.0], 12, 842_000),
            krx_bar("005930", 919, [71000.0, 71200.0, 70900.0, 71100.0], 15, 1_066_000),
            krx_bar("005930", 930, [71500.0, 71500.0, 71500.0, 71500.0], 100, 7_150_000),
            krx_bar("005930", 546, [0.0, 70000.0, 70000.0, 70000.0], 5, 350_000),
            krx_bar("005930", 547, [70000.0, 70000.0, 70000.0, 70000.0], 0, 0),
            krx_bar("005930", 1440, [70000.0, 70000.0, 70000.0, 70000.0], 5, 350_000),
            combined,
            index,
        ]);
        bars.entry("000001".to_owned()).or_default().insert(540, nxt);

        let m1 = aggregate_day(date, ClosedMinutePeriod::M1, &bars, 1_795_400_000);
        assert_eq!(m1.symbols, vec!["005930"]);
        let m1_bars: Vec<ClosedBar> = m1.stock_bars("005930").collect();
        assert_eq!(m1_bars.len(), 7);
        assert_eq!(m1_bars[2].value, 0);
        assert_eq!(m1_bars[5].minute, 919);
        assert_eq!(m1_bars[6], ClosedBar { minute: 930, open: 71500, high: 71500, low: 71500, close: 71500, volume: 100, value: 7_150_000 });

        let m3 = aggregate_day(date, ClosedMinutePeriod::M3, &bars, 1_795_400_000);
        let m3_bars: Vec<ClosedBar> = m3.stock_bars("005930").collect();
        assert_eq!(
            m3_bars,
            vec![
                ClosedBar { minute: 540, open: 70000, high: 71000, low: 69500, close: 69700, volume: 35, value: 2_111_000 },
                ClosedBar { minute: 543, open: 69700, high: 70400, low: 69600, close: 70300, volume: 20, value: 1_400_000 },
                ClosedBar { minute: 918, open: 71000, high: 71200, low: 70900, close: 71100, volume: 15, value: 1_066_000 },
                ClosedBar { minute: 930, open: 71500, high: 71500, low: 71500, close: 71500, volume: 100, value: 7_150_000 },
            ]
        );

        let m5 = aggregate_day(date, ClosedMinutePeriod::M5, &bars, 1_795_400_000);
        let m5_bars: Vec<ClosedBar> = m5.stock_bars("005930").collect();
        assert_eq!(
            m5_bars,
            vec![
                ClosedBar { minute: 540, open: 70000, high: 71000, low: 69500, close: 69900, volume: 43, value: 2_669_000 },
                ClosedBar { minute: 545, open: 69900, high: 70400, low: 69900, close: 70300, volume: 12, value: 842_000 },
                ClosedBar { minute: 915, open: 71000, high: 71200, low: 70900, close: 71100, volume: 15, value: 1_066_000 },
                ClosedBar { minute: 930, open: 71500, high: 71500, low: 71500, close: 71500, volume: 100, value: 7_150_000 },
            ]
        );

        let m10 = aggregate_day(date, ClosedMinutePeriod::M10, &bars, 1_795_400_000);
        assert_eq!(m10.stock_bars("005930").map(|bar| bar.minute).collect::<Vec<_>>(), vec![540, 910, 930]);

        let m15 = aggregate_day(date, ClosedMinutePeriod::M15, &bars, 1_795_400_000);
        assert_eq!(m15.stock_bars("005930").map(|bar| bar.minute).collect::<Vec<_>>(), vec![540, 915, 930]);

        let m30 = aggregate_day(date, ClosedMinutePeriod::M30, &bars, 1_795_400_000);
        assert_eq!(m30.stock_bars("005930").map(|bar| bar.minute).collect::<Vec<_>>(), vec![540, 900, 930]);

        let m60 = aggregate_day(date, ClosedMinutePeriod::M60, &bars, 1_795_400_000);
        let m60_bars: Vec<ClosedBar> = m60.stock_bars("005930").collect();
        assert_eq!(
            m60_bars,
            vec![
                ClosedBar { minute: 540, open: 70000, high: 71000, low: 69500, close: 70300, volume: 55, value: 3_511_000 },
                ClosedBar { minute: 900, open: 71000, high: 71500, low: 70900, close: 71500, volume: 115, value: 8_216_000 },
            ]
        );
    }

    #[test]
    fn encode_decode_round_trips_narrow_wide_and_empty_days() {
        let date = KstDate::new(2026, 11, 24).unwrap();

        let narrow_bars = map_of(vec![
            krx_bar("005930", 540, [70000.0, 71000.0, 69500.0, 70500.0], 1234, 86_000_000),
            krx_bar("000660", 545, [200000.0, 201000.0, 199000.0, 200500.0], 500, 100_250_000),
        ]);
        let narrow = aggregate_day(date, ClosedMinutePeriod::M5, &narrow_bars, 1_795_480_000);
        assert!(matches!(narrow.volume, ClosedVolume::Narrow(_)));
        assert_eq!(narrow.stock_index("000660"), Some(0));
        assert_eq!(narrow.stock_index("005930"), Some(1));
        assert_eq!(narrow.stock_index("999999"), None);
        assert_eq!(decode_day(&encode_day(&narrow)).unwrap(), narrow);

        let wide_volume = i64::from(u32::MAX) + 500;
        let wide_bars = map_of(vec![krx_bar("005930", 540, [100.0, 110.0, 95.0, 105.0], wide_volume, 400_000_000_000)]);
        let wide = aggregate_day(date, ClosedMinutePeriod::M1, &wide_bars, 1_795_480_000);
        assert!(matches!(wide.volume, ClosedVolume::Wide(_)));
        let decoded_wide = decode_day(&encode_day(&wide)).unwrap();
        assert_eq!(decoded_wide, wide);
        assert_eq!(decoded_wide.bar_at(0).volume, wide_volume as u64);

        let empty = aggregate_day(date, ClosedMinutePeriod::M15, &BTreeMap::new(), 1_795_480_000);
        assert_eq!(empty.bar_count(), 0);
        assert!(empty.volume.is_empty());
        assert_eq!(decode_day(&encode_day(&empty)).unwrap(), empty);
    }

    #[test]
    fn decode_rejects_corrupt_headers_lengths_order_and_ohlc() {
        let date = KstDate::new(2026, 11, 24).unwrap();
        let bars = map_of(vec![
            krx_bar("005930", 540, [70000.0, 71000.0, 69500.0, 70500.0], 10, 700_000),
            krx_bar("005930", 545, [70500.0, 71200.0, 70100.0, 71000.0], 20, 1_420_000),
        ]);
        let valid = encode_day(&aggregate_day(date, ClosedMinutePeriod::M5, &bars, 100));

        let mut bad_magic = valid.clone();
        bad_magic[0] = b'X';
        assert!(decode_day(&bad_magic).is_err());

        let mut bad_version = valid.clone();
        bad_version[4..8].copy_from_slice(&2u32.to_le_bytes());
        assert!(decode_day(&bad_version).is_err());

        let mut bad_reserved = valid.clone();
        bad_reserved[15] = 1;
        assert!(decode_day(&bad_reserved).is_err());

        let truncated = &valid[..valid.len() - 1];
        assert!(decode_day(truncated).is_err());

        let mut trailing = valid.clone();
        trailing.push(0);
        assert!(decode_day(&trailing).is_err());

        let mut huge_count = valid.clone();
        huge_count[20..24].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode_day(&huge_count).is_err());

        let minutes_offset = HEADER_LEN + (1 + 6) + 2 * 4;
        let mut misaligned = valid.clone();
        misaligned[minutes_offset..minutes_offset + 2].copy_from_slice(&541u16.to_le_bytes());
        assert!(decode_day(&misaligned).is_err());

        let mut out_of_order = valid.clone();
        out_of_order[minutes_offset..minutes_offset + 2].copy_from_slice(&545u16.to_le_bytes());
        out_of_order[minutes_offset + 2..minutes_offset + 4].copy_from_slice(&540u16.to_le_bytes());
        assert!(decode_day(&out_of_order).is_err());

        let high_offset = minutes_offset + 2 * 2 + 2 * 4;
        let mut bad_ohlc = valid.clone();
        bad_ohlc[high_offset..high_offset + 4].copy_from_slice(&69000u32.to_le_bytes());
        assert!(decode_day(&bad_ohlc).is_err());
    }

    #[test]
    fn read_day_and_read_period_enforce_mismatch_retention_corrupt_skip_and_before_filter() {
        let tmp = tempfile::tempdir().unwrap();
        let d1 = KstDate::new(2026, 11, 20).unwrap();
        let d2 = KstDate::new(2026, 11, 21).unwrap();
        let d3 = KstDate::new(2026, 11, 22).unwrap();
        let d4 = KstDate::new(2026, 11, 23).unwrap();

        fs::create_dir_all(closed_root(tmp.path()).join(".20261124.tmp-1")).unwrap();
        fs::write(closed_root(tmp.path()).join(".lock"), b"").unwrap();

        for (day, price) in [(d1, 10000.0), (d2, 20000.0), (d3, 30000.0), (d4, 40000.0)] {
            let encoded = encode_day(&aggregate_day(
                day,
                ClosedMinutePeriod::M1,
                &map_of(vec![krx_bar("005930", 540, [price, price, price, price], 10, 100_000)]),
                100,
            ));
            let path = closed_period_path(tmp.path(), &day.yyyymmdd(), ClosedMinutePeriod::M1);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, encoded).unwrap();
        }

        let mismatch_encoded = encode_day(&aggregate_day(
            d1,
            ClosedMinutePeriod::M5,
            &map_of(vec![krx_bar("005930", 540, [10000.0; 4], 10, 100_000)]),
            100,
        ));
        fs::write(closed_period_path(tmp.path(), &d2.yyyymmdd(), ClosedMinutePeriod::M5), mismatch_encoded).unwrap();
        assert!(read_day(tmp.path(), d2, ClosedMinutePeriod::M5).is_err());

        assert_eq!(available_days(tmp.path(), ClosedMinutePeriod::M1).unwrap(), vec![d1, d2, d3, d4]);

        let latest_m1 = read_period(tmp.path(), ClosedMinutePeriod::M1).unwrap();
        assert_eq!(latest_m1.skipped_corrupt, 0);
        assert_eq!(latest_m1.days.iter().map(|d| d.date).collect::<Vec<_>>(), vec![d3, d4]);

        fs::write(closed_period_path(tmp.path(), &d3.yyyymmdd(), ClosedMinutePeriod::M1), b"corrupt").unwrap();
        let with_corrupt = read_period(tmp.path(), ClosedMinutePeriod::M1).unwrap();
        assert_eq!(with_corrupt.skipped_corrupt, 1);
        assert_eq!(with_corrupt.days.iter().map(|d| d.date).collect::<Vec<_>>(), vec![d4]);

        let before_d4 = read_period_before(tmp.path(), ClosedMinutePeriod::M1, d4).unwrap();
        assert_eq!(before_d4.skipped_corrupt, 1);
        assert_eq!(before_d4.days.iter().map(|d| d.date).collect::<Vec<_>>(), vec![d2]);
    }

    #[test]
    fn aggregate_day_excludes_after_hours_and_pre_market_trades_across_all_periods() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let bars = map_of(vec![
            krx_bar("005930", 8 * 60 + 30, [99_000.0; 4], 999, 99_000_000),
            krx_bar("005930", 15 * 60, [70_000.0, 70_200.0, 69_900.0, 70_100.0], 100, 7_010_000),
            krx_bar("005930", 15 * 60 + 15, [70_100.0, 70_300.0, 70_000.0, 70_200.0], 150, 10_530_000),
            krx_bar("005930", 15 * 60 + 25, [98_000.0; 4], 500, 49_000_000),
            krx_bar("005930", 15 * 60 + 30, [70_500.0; 4], 200, 14_100_000),
            krx_bar("005930", 15 * 60 + 40, [95_000.0, 96_000.0, 94_000.0, 95_500.0], 5_000, 477_500_000),
            krx_bar("005930", 15 * 60 + 59, [97_000.0; 4], 4_000, 388_000_000),
            krx_bar("005930", 16 * 60, [99_000.0; 4], 3_000, 297_000_000),
        ]);

        let m15 = aggregate_day(date, ClosedMinutePeriod::M15, &bars, 100);
        assert_eq!(
            m15.stock_bars("005930").collect::<Vec<_>>(),
            vec![
                ClosedBar { minute: 15 * 60, open: 70_000, high: 70_200, low: 69_900, close: 70_100, volume: 100, value: 7_010_000 },
                ClosedBar { minute: 15 * 60 + 15, open: 70_100, high: 70_300, low: 70_000, close: 70_200, volume: 150, value: 10_530_000 },
                ClosedBar { minute: 15 * 60 + 30, open: 70_500, high: 70_500, low: 70_500, close: 70_500, volume: 200, value: 14_100_000 },
            ]
        );

        let m30 = aggregate_day(date, ClosedMinutePeriod::M30, &bars, 100);
        assert_eq!(
            m30.stock_bars("005930").collect::<Vec<_>>(),
            vec![
                ClosedBar { minute: 15 * 60, open: 70_000, high: 70_300, low: 69_900, close: 70_200, volume: 250, value: 17_540_000 },
                ClosedBar { minute: 15 * 60 + 30, open: 70_500, high: 70_500, low: 70_500, close: 70_500, volume: 200, value: 14_100_000 },
            ]
        );

        let m60 = aggregate_day(date, ClosedMinutePeriod::M60, &bars, 100);
        assert_eq!(
            m60.stock_bars("005930").collect::<Vec<_>>(),
            vec![ClosedBar { minute: 15 * 60, open: 70_000, high: 70_500, low: 69_900, close: 70_500, volume: 450, value: 31_640_000 }]
        );

        for period in ClosedMinutePeriod::ALL {
            let agg = aggregate_day(date, period, &bars, 100);
            assert!(agg.stock_bars("005930").all(|b| is_krx_regular_minute(b.minute)));
        }
    }
}
