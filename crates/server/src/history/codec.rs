use std::fmt;

pub const BUNDLE_VERSION: u8 = 1;
pub const MINUTES_PER_DAY: u16 = 1440;

const ZSTD_LEVEL: i32 = 9;
const MAX_DECOMPRESSED_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinuteBar {
    pub minute: u16,
    pub open: u64,
    pub high: u64,
    pub low: u64,
    pub close: u64,
    pub volume: u64,
    pub value: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodecError {
    EmptyBundle,
    UnsupportedVersion(u8),
    InvalidMinute(u16),
    NotAscending { prev: u16, next: u16 },
    InvalidOhlc { minute: u16, open: u64, high: u64, low: u64, close: u64 },
    TooManyBars(usize),
    Truncated,
    TrailingBytes,
    Overflow,
    Compress(String),
    Decompress(String),
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CodecError::EmptyBundle => f.write_str("empty minute bundle"),
            CodecError::UnsupportedVersion(v) => write!(f, "unsupported minute bundle version: {v}"),
            CodecError::InvalidMinute(m) => write!(f, "minute out of range: {m}"),
            CodecError::NotAscending { prev, next } => write!(f, "minutes are not strictly ascending: {prev} -> {next}"),
            CodecError::InvalidOhlc { minute, open, high, low, close } => {
                write!(f, "invalid ohlc at minute {minute}: o={open} h={high} l={low} c={close}")
            }
            CodecError::TooManyBars(n) => write!(f, "too many minute bars in a day: {n}"),
            CodecError::Truncated => f.write_str("truncated minute bundle payload"),
            CodecError::TrailingBytes => f.write_str("trailing bytes in minute bundle payload"),
            CodecError::Overflow => f.write_str("integer overflow while decoding minute bundle"),
            CodecError::Compress(msg) => write!(f, "minute bundle compression failed: {msg}"),
            CodecError::Decompress(msg) => write!(f, "minute bundle decompression failed: {msg}"),
        }
    }
}

impl std::error::Error for CodecError {}

pub fn encode_minute_day(bars: &[MinuteBar]) -> Result<Vec<u8>, CodecError> {
    if bars.len() > usize::from(MINUTES_PER_DAY) {
        return Err(CodecError::TooManyBars(bars.len()));
    }
    let mut prev_minute: Option<u16> = None;
    for bar in bars {
        if bar.minute >= MINUTES_PER_DAY {
            return Err(CodecError::InvalidMinute(bar.minute));
        }
        if let Some(prev) = prev_minute && bar.minute <= prev {
            return Err(CodecError::NotAscending { prev, next: bar.minute });
        }
        if bar.low > bar.open.min(bar.close) || bar.open.max(bar.close) > bar.high {
            return Err(CodecError::InvalidOhlc {
                minute: bar.minute,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
            });
        }
        prev_minute = Some(bar.minute);
    }

    let mut raw = Vec::with_capacity(1 + bars.len() * 14);
    write_uleb_u64(&mut raw, bars.len() as u64);

    let mut prev_min = 0u16;
    for (idx, bar) in bars.iter().enumerate() {
        let delta = if idx == 0 { bar.minute } else { bar.minute - prev_min };
        write_uleb_u64(&mut raw, u64::from(delta));
        prev_min = bar.minute;
    }

    let mut prev_close = 0u64;
    for bar in bars {
        let diff = i128::from(bar.open) - i128::from(prev_close);
        write_uleb_u128(&mut raw, zigzag_encode(diff));
        prev_close = bar.close;
    }

    for bar in bars {
        let diff = i128::from(bar.close) - i128::from(bar.open);
        write_uleb_u128(&mut raw, zigzag_encode(diff));
    }

    for bar in bars {
        let wick = bar.high - bar.open.max(bar.close);
        write_uleb_u64(&mut raw, wick);
    }

    for bar in bars {
        let wick = bar.open.min(bar.close) - bar.low;
        write_uleb_u64(&mut raw, wick);
    }

    for bar in bars {
        write_uleb_u64(&mut raw, bar.volume);
    }

    for bar in bars {
        let approx = (u128::from(bar.close) * u128::from(bar.volume)) / 100;
        let diff = i128::from(bar.value) - (approx as i128);
        write_uleb_u128(&mut raw, zigzag_encode(diff));
    }

    let compressed = zstd::bulk::compress(&raw, ZSTD_LEVEL).map_err(|e| CodecError::Compress(e.to_string()))?;
    let mut out = Vec::with_capacity(1 + compressed.len());
    out.push(BUNDLE_VERSION);
    out.extend_from_slice(&compressed);
    Ok(out)
}

pub struct MinuteDecoder {
    decompressor: zstd::bulk::Decompressor<'static>,
    raw_buf: Vec<u8>,
    open_deltas: Vec<i128>,
}

impl MinuteDecoder {
    pub fn new() -> Result<Self, CodecError> {
        let decompressor = zstd::bulk::Decompressor::new().map_err(|e| CodecError::Decompress(e.to_string()))?;
        Ok(Self {
            decompressor,
            raw_buf: Vec::with_capacity(MAX_DECOMPRESSED_BYTES),
            open_deltas: Vec::new(),
        })
    }

    pub fn decode(&mut self, bytes: &[u8]) -> Result<Vec<MinuteBar>, CodecError> {
        let Some((&version, payload)) = bytes.split_first() else {
            return Err(CodecError::EmptyBundle);
        };
        if version != BUNDLE_VERSION {
            return Err(CodecError::UnsupportedVersion(version));
        }
        self.raw_buf.clear();
        self.decompressor
            .decompress_to_buffer(payload, &mut self.raw_buf)
            .map_err(|e| CodecError::Decompress(e.to_string()))?;
        decode_raw(&self.raw_buf, &mut self.open_deltas)
    }
}

pub fn decode_minute_day(bytes: &[u8]) -> Result<Vec<MinuteBar>, CodecError> {
    let mut decoder = MinuteDecoder::new()?;
    decoder.decode(bytes)
}

fn decode_raw(raw: &[u8], open_deltas: &mut Vec<i128>) -> Result<Vec<MinuteBar>, CodecError> {
    let mut cursor = 0usize;
    let count_u64 = read_uleb_u64(raw, &mut cursor)?;
    let count = usize::try_from(count_u64).map_err(|_| CodecError::Overflow)?;
    if count > usize::from(MINUTES_PER_DAY) {
        return Err(CodecError::TooManyBars(count));
    }

    let mut bars = vec![
        MinuteBar {
            minute: 0,
            open: 0,
            high: 0,
            low: 0,
            close: 0,
            volume: 0,
            value: 0,
        };
        count
    ];

    let mut prev_min = 0u16;
    for (idx, bar) in bars.iter_mut().enumerate() {
        let delta = read_uleb_u64(raw, &mut cursor)?;
        let minute = if idx == 0 {
            u16::try_from(delta).map_err(|_| CodecError::Overflow)?
        } else {
            if delta == 0 {
                return Err(CodecError::NotAscending { prev: prev_min, next: prev_min });
            }
            let sum = u64::from(prev_min).checked_add(delta).ok_or(CodecError::Overflow)?;
            u16::try_from(sum).map_err(|_| CodecError::Overflow)?
        };
        if minute >= MINUTES_PER_DAY {
            return Err(CodecError::InvalidMinute(minute));
        }
        bar.minute = minute;
        prev_min = minute;
    }

    open_deltas.clear();
    open_deltas.reserve(count);
    for _ in 0..count {
        open_deltas.push(zigzag_decode(read_uleb_u128(raw, &mut cursor)?));
    }

    let mut prev_close = 0u64;
    for (bar, &open_delta) in bars.iter_mut().zip(open_deltas.iter()) {
        let close_delta = zigzag_decode(read_uleb_u128(raw, &mut cursor)?);
        let open_i128 = i128::from(prev_close).checked_add(open_delta).ok_or(CodecError::Overflow)?;
        let open = u64::try_from(open_i128).map_err(|_| CodecError::Overflow)?;
        let close_i128 = i128::from(open).checked_add(close_delta).ok_or(CodecError::Overflow)?;
        let close = u64::try_from(close_i128).map_err(|_| CodecError::Overflow)?;
        bar.open = open;
        bar.close = close;
        prev_close = close;
    }

    for bar in &mut bars {
        let wick = read_uleb_u64(raw, &mut cursor)?;
        bar.high = bar.open.max(bar.close).checked_add(wick).ok_or(CodecError::Overflow)?;
    }

    for bar in &mut bars {
        let wick = read_uleb_u64(raw, &mut cursor)?;
        bar.low = bar.open.min(bar.close).checked_sub(wick).ok_or(CodecError::Overflow)?;
    }

    for bar in &mut bars {
        bar.volume = read_uleb_u64(raw, &mut cursor)?;
    }

    for bar in &mut bars {
        let residual = zigzag_decode(read_uleb_u128(raw, &mut cursor)?);
        let approx = (u128::from(bar.close) * u128::from(bar.volume)) / 100;
        let value_i128 = (approx as i128).checked_add(residual).ok_or(CodecError::Overflow)?;
        bar.value = u64::try_from(value_i128).map_err(|_| CodecError::Overflow)?;
    }

    if cursor != raw.len() {
        return Err(CodecError::TrailingBytes);
    }

    Ok(bars)
}

fn zigzag_encode(value: i128) -> u128 {
    ((value << 1) ^ (value >> 127)) as u128
}

fn zigzag_decode(value: u128) -> i128 {
    ((value >> 1) as i128) ^ -((value & 1) as i128)
}

fn write_uleb_u64(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
}

fn read_uleb_u64(input: &[u8], cursor: &mut usize) -> Result<u64, CodecError> {
    let mut result = 0u64;
    let mut shift = 0u32;
    loop {
        let byte = *input.get(*cursor).ok_or(CodecError::Truncated)?;
        *cursor += 1;
        if shift == 63 && byte > 1 {
            return Err(CodecError::Overflow);
        }
        result |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result);
        }
        shift += 7;
    }
}

fn write_uleb_u128(out: &mut Vec<u8>, mut value: u128) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
}

fn read_uleb_u128(input: &[u8], cursor: &mut usize) -> Result<u128, CodecError> {
    let mut result = 0u128;
    let mut shift = 0u32;
    loop {
        let byte = *input.get(*cursor).ok_or(CodecError::Truncated)?;
        *cursor += 1;
        if shift == 126 && byte > 3 {
            return Err(CodecError::Overflow);
        }
        result |= u128::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result);
        }
        shift += 7;
    }
}

#[cfg(test)]
pub(crate) fn synthetic_tick_day(seed: u64, count: usize) -> Vec<MinuteBar> {
    let mut state = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
    let mut next = || {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        state
    };
    let tick = 10_000u64;
    let mut price = 5_000_000u64 + ((next() >> 40) % 400) * tick;
    let mut bars = Vec::with_capacity(count);
    let mut minute = 540u16;
    for _ in 0..count {
        let open_shift = ((next() >> 33) % 3) as i64 - 1;
        let open = ((price as i64) + open_shift * (tick as i64)).max(tick as i64) as u64;
        let close_shift = ((next() >> 33) % 5) as i64 - 2;
        let close = ((open as i64) + close_shift * (tick as i64)).max(tick as i64) as u64;
        let high = open.max(close) + ((next() >> 33) % 3) * tick;
        let low = open.min(close).saturating_sub(((next() >> 33) % 3) * tick).max(tick);
        let volume = 50 + ((next() >> 33) % 8_000);
        let avg_price = (u128::from(open) + u128::from(close)) / 2;
        let value = ((avg_price * u128::from(volume)) / 100) as u64;
        bars.push(MinuteBar {
            minute,
            open,
            high,
            low,
            close,
            volume,
            value,
        });
        price = close;
        minute += 1 + u16::from(((next() >> 40) % 5) == 0);
        if minute >= 930 {
            break;
        }
    }
    bars
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_empty_single_full_index_and_large_values() {
        let empty = encode_minute_day(&[]).unwrap();
        assert_eq!(empty[0], BUNDLE_VERSION);
        assert_eq!(decode_minute_day(&empty).unwrap(), Vec::<MinuteBar>::new());

        let single = vec![MinuteBar {
            minute: 540,
            open: 7_500_000,
            high: 7_520_000,
            low: 7_490_000,
            close: 7_510_000,
            volume: 12_345,
            value: 927_109_500,
        }];
        assert_eq!(decode_minute_day(&encode_minute_day(&single).unwrap()).unwrap(), single);

        let full: Vec<MinuteBar> = (0..381u16)
            .map(|i| {
                let open = 5_000_000 + u64::from(i) * 10_000;
                let close = open + 10_000;
                MinuteBar {
                    minute: 540 + i,
                    open,
                    high: close + 10_000,
                    low: open - 10_000,
                    close,
                    volume: 1_000 + u64::from(i),
                    value: (close / 100) * (1_000 + u64::from(i)),
                }
            })
            .collect();
        let encoded_full = encode_minute_day(&full).unwrap();
        assert_eq!(decode_minute_day(&encoded_full).unwrap(), full);

        let index_bars = vec![
            MinuteBar {
                minute: 540,
                open: 505_969,
                high: 506_120,
                low: 505_801,
                close: 506_045,
                volume: 0,
                value: 0,
            },
            MinuteBar {
                minute: 541,
                open: 506_045,
                high: 506_500,
                low: 506_000,
                close: 506_412,
                volume: 0,
                value: 0,
            },
        ];
        assert_eq!(decode_minute_day(&encode_minute_day(&index_bars).unwrap()).unwrap(), index_bars);

        let large_close = 100_000_000_000u64;
        let large_volume = 500_000_000_000u64;
        assert!(large_close.checked_mul(large_volume).is_none());
        let large_value = ((u128::from(large_close) * u128::from(large_volume)) / 100) as u64;
        let huge_bars = vec![
            MinuteBar {
                minute: 540,
                open: large_close,
                high: large_close + 500,
                low: large_close - 500,
                close: large_close,
                volume: large_volume,
                value: large_value,
            },
            MinuteBar {
                minute: 541,
                open: u64::MAX - 10,
                high: u64::MAX,
                low: u64::MAX - 20,
                close: u64::MAX - 5,
                volume: u64::MAX,
                value: u64::MAX,
            },
        ];
        let mut decoder = MinuteDecoder::new().unwrap();
        assert_eq!(decoder.decode(&encode_minute_day(&huge_bars).unwrap()).unwrap(), huge_bars);
    }

    #[test]
    fn rejects_invalid_bars_on_encode() {
        let valid = MinuteBar {
            minute: 540,
            open: 100,
            high: 110,
            low: 90,
            close: 105,
            volume: 10,
            value: 10,
        };
        assert!(matches!(
            encode_minute_day(&[MinuteBar { low: 101, ..valid }]),
            Err(CodecError::InvalidOhlc { minute: 540, .. })
        ));
        assert!(matches!(
            encode_minute_day(&[MinuteBar { close: 85, ..valid }]),
            Err(CodecError::InvalidOhlc { minute: 540, .. })
        ));
        assert!(matches!(
            encode_minute_day(&[MinuteBar { high: 99, ..valid }]),
            Err(CodecError::InvalidOhlc { minute: 540, .. })
        ));
        assert!(matches!(
            encode_minute_day(&[MinuteBar { high: 104, ..valid }]),
            Err(CodecError::InvalidOhlc { minute: 540, .. })
        ));
        assert_eq!(
            encode_minute_day(&[MinuteBar { minute: 1440, ..valid }]),
            Err(CodecError::InvalidMinute(1440))
        );
        assert_eq!(
            encode_minute_day(&[valid, valid]),
            Err(CodecError::NotAscending { prev: 540, next: 540 })
        );
        assert_eq!(
            encode_minute_day(&[MinuteBar { minute: 541, ..valid }, valid]),
            Err(CodecError::NotAscending { prev: 541, next: 540 })
        );
    }

    #[test]
    fn rejects_corrupt_bundles_on_decode() {
        assert_eq!(decode_minute_day(&[]), Err(CodecError::EmptyBundle));
        assert_eq!(decode_minute_day(&[2, 0, 1, 2]), Err(CodecError::UnsupportedVersion(2)));

        let encoded = encode_minute_day(&[MinuteBar {
            minute: 540,
            open: 1000,
            high: 1010,
            low: 990,
            close: 1005,
            volume: 100,
            value: 1005,
        }])
        .unwrap();
        assert!(matches!(decode_minute_day(&encoded[..encoded.len() - 3]), Err(CodecError::Decompress(_))));

        let mut trailing_raw = vec![0u8, 0u8];
        let mut trailing_bundle = vec![BUNDLE_VERSION];
        trailing_bundle.extend_from_slice(&zstd::bulk::compress(&trailing_raw, ZSTD_LEVEL).unwrap());
        assert_eq!(decode_minute_day(&trailing_bundle), Err(CodecError::TrailingBytes));

        trailing_raw.clear();
        write_uleb_u64(&mut trailing_raw, 1);
        let mut truncated_bundle = vec![BUNDLE_VERSION];
        truncated_bundle.extend_from_slice(&zstd::bulk::compress(&trailing_raw, ZSTD_LEVEL).unwrap());
        assert_eq!(decode_minute_day(&truncated_bundle), Err(CodecError::Truncated));

        let mut too_many_raw = Vec::new();
        write_uleb_u64(&mut too_many_raw, 1441);
        let mut too_many_bundle = vec![BUNDLE_VERSION];
        too_many_bundle.extend_from_slice(&zstd::bulk::compress(&too_many_raw, ZSTD_LEVEL).unwrap());
        assert_eq!(decode_minute_day(&too_many_bundle), Err(CodecError::TooManyBars(1441)));
    }

    #[test]
    fn realistic_day_compresses_within_eight_bytes_per_bar() {
        let mut total_bytes = 0usize;
        let mut total_bars = 0usize;
        for seed in 1..=20u64 {
            let bars = synthetic_tick_day(seed, 280);
            assert!(bars.len() >= 250);
            let encoded = encode_minute_day(&bars).unwrap();
            assert_eq!(decode_minute_day(&encoded).unwrap(), bars);
            total_bytes += encoded.len();
            total_bars += bars.len();
        }
        let bytes_per_bar = total_bytes as f64 / total_bars as f64;
        assert!(bytes_per_bar <= 8.0, "expected <= 8.0 bytes/bar, got {bytes_per_bar:.2}");
    }
}
