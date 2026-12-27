use std::ops::{Deref, DerefMut};
use std::sync::Mutex;

use domain::{KstDate, Ohlcv, Price, Volume};

use super::types::{HistoryError, MinuteBar, MinuteDay, MinuteOfDay};

const BUNDLE_VERSION: u8 = 1;
const ZSTD_LEVEL: i32 = 9;
pub(super) const MAX_DECOMPRESSED_BYTES: usize = 512 * 1024;
const INITIAL_RAW_BUF_CAPACITY: usize = 16 * 1024;
const MINUTES_PER_DAY: usize = 1440;
const DECODER_POOL_CAP: usize = 12;

static DECODER_POOL: Mutex<Vec<MinuteDecoder>> = Mutex::new(Vec::new());

pub(super) fn encode_minute_day(day: &MinuteDay) -> Result<Vec<u8>, HistoryError> {
    let bars = day.bars();
    let mut raw = Vec::with_capacity(1 + bars.len() * 14);
    write_uleb_u64(&mut raw, bars.len() as u64);

    let mut prev_min = 0u16;
    for (idx, bar) in bars.iter().enumerate() {
        let minute = bar.minute().get();
        let delta = if idx == 0 { minute } else { minute - prev_min };
        write_uleb_u64(&mut raw, u64::from(delta));
        prev_min = minute;
    }

    let mut prev_close = 0u64;
    for bar in bars {
        let open = bar.ohlcv().open().centi();
        let diff = i128::from(open) - i128::from(prev_close);
        write_uleb_u128(&mut raw, zigzag_encode(diff));
        prev_close = bar.ohlcv().close().centi();
    }

    for bar in bars {
        let ohlcv = bar.ohlcv();
        let diff = i128::from(ohlcv.close().centi()) - i128::from(ohlcv.open().centi());
        write_uleb_u128(&mut raw, zigzag_encode(diff));
    }

    for bar in bars {
        let ohlcv = bar.ohlcv();
        let wick = ohlcv.high().centi() - ohlcv.open().centi().max(ohlcv.close().centi());
        write_uleb_u64(&mut raw, wick);
    }

    for bar in bars {
        let ohlcv = bar.ohlcv();
        let wick = ohlcv.open().centi().min(ohlcv.close().centi()) - ohlcv.low().centi();
        write_uleb_u64(&mut raw, wick);
    }

    for bar in bars {
        write_uleb_u64(&mut raw, bar.ohlcv().volume().0);
    }

    for bar in bars {
        let close = bar.ohlcv().close().centi();
        let volume = bar.ohlcv().volume().0;
        let approx = (u128::from(close) * u128::from(volume)) / 100;
        let diff = i128::from(bar.traded_won()) - (approx as i128);
        write_uleb_u128(&mut raw, zigzag_encode(diff));
    }

    let compressed = zstd::bulk::compress(&raw, ZSTD_LEVEL).map_err(|e| HistoryError::Codec(e.to_string()))?;
    let mut out = Vec::with_capacity(1 + compressed.len());
    out.push(BUNDLE_VERSION);
    out.extend_from_slice(&compressed);
    Ok(out)
}

pub(super) struct MinuteDecoder {
    decompressor: zstd::bulk::Decompressor<'static>,
    raw_buf: Vec<u8>,
    minutes: Vec<MinuteOfDay>,
    open_deltas: Vec<i128>,
    opens: Vec<u64>,
    closes: Vec<u64>,
    highs: Vec<u64>,
    lows: Vec<u64>,
    volumes: Vec<u64>,
}

impl MinuteDecoder {
    pub(super) fn new() -> Result<Self, HistoryError> {
        let decompressor = zstd::bulk::Decompressor::new().map_err(|e| HistoryError::Codec(e.to_string()))?;
        Ok(Self {
            decompressor,
            raw_buf: Vec::with_capacity(INITIAL_RAW_BUF_CAPACITY),
            minutes: Vec::new(),
            open_deltas: Vec::new(),
            opens: Vec::new(),
            closes: Vec::new(),
            highs: Vec::new(),
            lows: Vec::new(),
            volumes: Vec::new(),
        })
    }

    pub(super) fn decode(&mut self, day: KstDate, bytes: &[u8]) -> Result<MinuteDay, HistoryError> {
        let Some((&version, payload)) = bytes.split_first() else {
            return Err(HistoryError::Corrupt("empty minute bundle".to_owned()));
        };
        if version != BUNDLE_VERSION {
            return Err(HistoryError::Corrupt(format!("unsupported minute bundle version: {version}")));
        }
        let target_capacity = match zstd::zstd_safe::get_frame_content_size(payload) {
            Ok(Some(size)) => {
                if size > MAX_DECOMPRESSED_BYTES as u64 {
                    return Err(HistoryError::Corrupt(format!(
                        "decompressed minute bundle exceeds limit: {size} > {MAX_DECOMPRESSED_BYTES}"
                    )));
                }
                size as usize
            }
            Ok(None) => MAX_DECOMPRESSED_BYTES + 1,
            Err(_) => {
                return Err(HistoryError::Corrupt("invalid zstd frame header in minute bundle".to_owned()));
            }
        };
        if zstd::zstd_safe::find_frame_compressed_size(payload).ok() != Some(payload.len()) {
            return Err(HistoryError::Corrupt("minute bundle must hold exactly one zstd frame".to_owned()));
        }
        self.raw_buf.clear();
        if self.raw_buf.capacity() < target_capacity {
            self.raw_buf.reserve(target_capacity);
        }
        self.decompressor
            .decompress_to_buffer(payload, &mut self.raw_buf)
            .map_err(|e| HistoryError::Corrupt(format!("minute bundle decompression failed: {e}")))?;
        if self.raw_buf.len() > MAX_DECOMPRESSED_BYTES {
            return Err(HistoryError::Corrupt(format!(
                "decompressed minute bundle exceeds limit: {} > {MAX_DECOMPRESSED_BYTES}",
                self.raw_buf.len()
            )));
        }
        self.decode_raw(day)
    }

    pub(super) fn decode_with_count(
        &mut self,
        day: KstDate,
        expected_bars: i64,
        bytes: &[u8],
    ) -> Result<MinuteDay, HistoryError> {
        let minute_day = self.decode(day, bytes)?;
        let actual_bars = minute_day.bars().len();
        if i64::try_from(actual_bars).ok() != Some(expected_bars) {
            return Err(HistoryError::Corrupt(format!(
                "minute_days.bars mismatch on {day}: column={expected_bars}, decoded={actual_bars}"
            )));
        }
        Ok(minute_day)
    }

    fn decode_raw(&mut self, day: KstDate) -> Result<MinuteDay, HistoryError> {
        let raw = self.raw_buf.as_slice();
        let mut cursor = 0usize;
        let count_u64 = read_uleb_u64(raw, &mut cursor)?;
        let count = usize::try_from(count_u64)
            .map_err(|_| HistoryError::Corrupt("minute bar count overflow".to_owned()))?;
        if count == 0 || count > MINUTES_PER_DAY {
            return Err(HistoryError::Corrupt(format!("invalid minute bar count: {count}")));
        }

        self.minutes.clear();
        self.minutes.reserve(count);
        let mut prev_min = 0u16;
        for idx in 0..count {
            let delta = match raw.get(cursor) {
                Some(&byte) if byte < 0x80 => {
                    cursor += 1;
                    u64::from(byte)
                }
                _ => read_uleb_u64(raw, &mut cursor)?,
            };
            let raw_minute = if idx == 0 {
                u16::try_from(delta).map_err(|_| HistoryError::Corrupt("minute overflow".to_owned()))?
            } else {
                if delta == 0 {
                    return Err(HistoryError::Corrupt(format!("duplicate minute in bundle: {prev_min}")));
                }
                let sum = u64::from(prev_min)
                    .checked_add(delta)
                    .ok_or_else(|| HistoryError::Corrupt("minute overflow".to_owned()))?;
                u16::try_from(sum).map_err(|_| HistoryError::Corrupt("minute overflow".to_owned()))?
            };
            let minute = MinuteOfDay::new(raw_minute).map_err(|e| HistoryError::Corrupt(e.to_string()))?;
            self.minutes.push(minute);
            prev_min = raw_minute;
        }

        self.open_deltas.clear();
        self.open_deltas.reserve(count);
        for _ in 0..count {
            self.open_deltas.push(read_uleb_zigzag65(raw, &mut cursor)?);
        }

        self.opens.clear();
        self.opens.reserve(count);
        self.closes.clear();
        self.closes.reserve(count);
        let mut prev_close = 0u64;
        for &open_delta in &self.open_deltas {
            let close_delta = read_uleb_zigzag65(raw, &mut cursor)?;
            let open_i128 = i128::from(prev_close)
                .checked_add(open_delta)
                .ok_or_else(|| HistoryError::Corrupt("open price overflow".to_owned()))?;
            let open = u64::try_from(open_i128)
                .map_err(|_| HistoryError::Corrupt("open price out of range".to_owned()))?;
            let close_i128 = i128::from(open)
                .checked_add(close_delta)
                .ok_or_else(|| HistoryError::Corrupt("close price overflow".to_owned()))?;
            let close = u64::try_from(close_i128)
                .map_err(|_| HistoryError::Corrupt("close price out of range".to_owned()))?;
            self.opens.push(open);
            self.closes.push(close);
            prev_close = close;
        }

        self.highs.clear();
        self.highs.reserve(count);
        for idx in 0..count {
            let wick = read_uleb_u64(raw, &mut cursor)?;
            let high = self.opens[idx]
                .max(self.closes[idx])
                .checked_add(wick)
                .ok_or_else(|| HistoryError::Corrupt("high price overflow".to_owned()))?;
            self.highs.push(high);
        }

        self.lows.clear();
        self.lows.reserve(count);
        for idx in 0..count {
            let wick = read_uleb_u64(raw, &mut cursor)?;
            let low = self.opens[idx]
                .min(self.closes[idx])
                .checked_sub(wick)
                .ok_or_else(|| HistoryError::Corrupt("low price underflow".to_owned()))?;
            self.lows.push(low);
        }

        self.volumes.clear();
        self.volumes.reserve(count);
        for _ in 0..count {
            self.volumes.push(read_uleb_u64(raw, &mut cursor)?);
        }

        let mut bars = Vec::with_capacity(count);
        for idx in 0..count {
            let residual = zigzag_decode(read_uleb_u128(raw, &mut cursor)?);
            let close_val = self.closes[idx];
            let volume = self.volumes[idx];
            let approx = (u128::from(close_val) * u128::from(volume)) / 100;
            let value_i128 = (approx as i128)
                .checked_add(residual)
                .ok_or_else(|| HistoryError::Corrupt("traded_won overflow".to_owned()))?;
            let traded_won = u64::try_from(value_i128)
                .map_err(|_| HistoryError::Corrupt("traded_won out of range".to_owned()))?;

            let open = Price::from_centi(self.opens[idx])
                .ok_or_else(|| HistoryError::Corrupt("zero open price in minute bundle".to_owned()))?;
            let high = Price::from_centi(self.highs[idx])
                .ok_or_else(|| HistoryError::Corrupt("zero high price in minute bundle".to_owned()))?;
            let low = Price::from_centi(self.lows[idx])
                .ok_or_else(|| HistoryError::Corrupt("zero low price in minute bundle".to_owned()))?;
            let close = Price::from_centi(close_val)
                .ok_or_else(|| HistoryError::Corrupt("zero close price in minute bundle".to_owned()))?;
            let ohlcv = Ohlcv::try_new(open, high, low, close, Volume(volume))
                .map_err(|e| HistoryError::Corrupt(format!("invalid ohlcv in minute bundle: {e}")))?;
            bars.push(MinuteBar::new(self.minutes[idx], ohlcv, traded_won));
        }

        if cursor != raw.len() {
            return Err(HistoryError::Corrupt("trailing bytes in minute bundle payload".to_owned()));
        }

        MinuteDay::from_validated(day, bars).map_err(|e| HistoryError::Corrupt(e.to_string()))
    }
}

pub(super) struct PooledDecoder {
    inner: Option<MinuteDecoder>,
}

impl PooledDecoder {
    pub(super) fn checkout() -> Result<Self, HistoryError> {
        if let Ok(mut pool) = DECODER_POOL.lock() && let Some(decoder) = pool.pop() {
            return Ok(Self { inner: Some(decoder) });
        }
        Ok(Self { inner: Some(MinuteDecoder::new()?) })
    }
}

impl Deref for PooledDecoder {
    type Target = MinuteDecoder;

    fn deref(&self) -> &Self::Target {
        self.inner.as_ref().expect("pooled decoder present while guard lives")
    }
}

impl DerefMut for PooledDecoder {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.inner.as_mut().expect("pooled decoder present while guard lives")
    }
}

impl Drop for PooledDecoder {
    fn drop(&mut self) {
        if let Some(decoder) = self.inner.take() && let Ok(mut pool) = DECODER_POOL.lock() && pool.len() < DECODER_POOL_CAP {
            pool.push(decoder);
        }
    }
}

#[cfg(test)]
pub(super) fn decode_minute_day(day: KstDate, bytes: &[u8]) -> Result<MinuteDay, HistoryError> {
    let mut decoder = PooledDecoder::checkout()?;
    decoder.decode(day, bytes)
}

pub(super) fn run_chunked_parallel<T: Sync, R: Send>(
    items: &[T],
    max_threads: usize,
    work: impl Fn(&[T]) -> Result<Vec<R>, HistoryError> + Sync,
) -> Result<Vec<R>, HistoryError> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let threads = std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1)
        .min(max_threads)
        .min(items.len())
        .max(1);
    let chunk_size = items.len().div_ceil(threads);
    let work_ref = &work;
    let chunk_results = std::thread::scope(|scope| {
        let handles: Vec<_> = items
            .chunks(chunk_size)
            .map(|chunk| scope.spawn(move || work_ref(chunk)))
            .collect();
        let mut results = Vec::with_capacity(handles.len());
        for handle in handles {
            match handle.join() {
                Ok(res) => results.push(res),
                Err(_) => results.push(Err(HistoryError::Codec("minute codec worker panicked".to_owned()))),
            }
        }
        results
    });

    let mut out = Vec::with_capacity(items.len());
    for part in chunk_results {
        out.extend(part?);
    }
    Ok(out)
}

fn zigzag_encode(value: i128) -> u128 {
    ((value << 1) ^ (value >> 127)) as u128
}

fn zigzag_decode(value: u128) -> i128 {
    ((value >> 1) as i128) ^ -((value & 1) as i128)
}

fn zigzag_decode_u64(value: u64) -> i128 {
    i128::from(((value >> 1) as i64) ^ -((value & 1) as i64))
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

const ULEB_CONTINUATION_BITS: u64 = 0x8080_8080_8080_8080;

#[inline(always)]
fn read_uleb_within_word(input: &[u8], cursor: &mut usize) -> Option<u64> {
    let word = u64::from_le_bytes(*input.get(*cursor..)?.first_chunk()?);
    let terminators = !word & ULEB_CONTINUATION_BITS;
    if terminators == 0 {
        return None;
    }
    let last_bit = terminators.trailing_zeros();
    let septets = word & (terminators ^ (terminators - 1)) & !ULEB_CONTINUATION_BITS;
    let pairs = (septets & 0x007f_007f_007f_007f) | ((septets & 0x7f00_7f00_7f00_7f00) >> 1);
    let quads = (pairs & 0x0000_3fff_0000_3fff) | ((pairs & 0x3fff_0000_3fff_0000) >> 2);
    let value = (quads & 0x0fff_ffff) | ((quads & 0x0fff_ffff_0000_0000) >> 4);
    let extra_bytes = last_bit / 8;
    let last_septet_or_single = (value | u64::from(extra_bytes == 0)) >> (extra_bytes * 7);
    if last_septet_or_single == 0 {
        return None;
    }
    *cursor += extra_bytes as usize + 1;
    Some(value)
}

#[inline(always)]
fn read_uleb_u64(input: &[u8], cursor: &mut usize) -> Result<u64, HistoryError> {
    if let Some(value) = read_uleb_within_word(input, cursor) {
        return Ok(value);
    }
    let mut position = *cursor;
    let value = read_uleb_u64_bytewise(input, &mut position);
    *cursor = position;
    value
}

#[cold]
fn read_uleb_u64_bytewise(input: &[u8], cursor: &mut usize) -> Result<u64, HistoryError> {
    let first = *input
        .get(*cursor)
        .ok_or_else(|| HistoryError::Corrupt("truncated minute bundle payload".to_owned()))?;
    *cursor += 1;
    if first < 0x80 {
        return Ok(u64::from(first));
    }
    let mut result = u64::from(first & 0x7f);
    let mut shift = 7u32;
    loop {
        let byte = *input
            .get(*cursor)
            .ok_or_else(|| HistoryError::Corrupt("truncated minute bundle payload".to_owned()))?;
        *cursor += 1;
        if shift == 63 && byte > 1 {
            return Err(HistoryError::Corrupt("overlong u64 uleb128 in minute bundle".to_owned()));
        }
        if byte == 0 {
            return Err(HistoryError::Corrupt("non-canonical u64 uleb128 in minute bundle".to_owned()));
        }
        result |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result);
        }
        shift += 7;
    }
}

#[inline(always)]
fn read_uleb_zigzag65(input: &[u8], cursor: &mut usize) -> Result<i128, HistoryError> {
    if let Some(value) = read_uleb_within_word(input, cursor) {
        return Ok(zigzag_decode_u64(value));
    }
    let mut position = *cursor;
    let value = read_uleb_zigzag65_bytewise(input, &mut position);
    *cursor = position;
    value
}

#[cold]
fn read_uleb_zigzag65_bytewise(input: &[u8], cursor: &mut usize) -> Result<i128, HistoryError> {
    let first = *input
        .get(*cursor)
        .ok_or_else(|| HistoryError::Corrupt("truncated minute bundle payload".to_owned()))?;
    *cursor += 1;
    if first < 0x80 {
        return Ok(zigzag_decode(u128::from(first)));
    }
    let mut result = u128::from(first & 0x7f);
    let mut shift = 7u32;
    loop {
        let byte = *input
            .get(*cursor)
            .ok_or_else(|| HistoryError::Corrupt("truncated minute bundle payload".to_owned()))?;
        *cursor += 1;
        if shift == 63 && byte > 3 {
            return Err(HistoryError::Corrupt("overlong delta uleb128 in minute bundle".to_owned()));
        }
        if byte == 0 {
            return Err(HistoryError::Corrupt("non-canonical delta uleb128 in minute bundle".to_owned()));
        }
        result |= u128::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(zigzag_decode(result));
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

#[inline(always)]
fn read_uleb_u128(input: &[u8], cursor: &mut usize) -> Result<u128, HistoryError> {
    if let Some(value) = read_uleb_within_word(input, cursor) {
        return Ok(u128::from(value));
    }
    let mut position = *cursor;
    let value = read_uleb_u128_bytewise(input, &mut position);
    *cursor = position;
    value
}

#[cold]
fn read_uleb_u128_bytewise(input: &[u8], cursor: &mut usize) -> Result<u128, HistoryError> {
    let first = *input
        .get(*cursor)
        .ok_or_else(|| HistoryError::Corrupt("truncated minute bundle payload".to_owned()))?;
    *cursor += 1;
    if first < 0x80 {
        return Ok(u128::from(first));
    }
    let mut result = u128::from(first & 0x7f);
    let mut shift = 7u32;
    loop {
        let byte = *input
            .get(*cursor)
            .ok_or_else(|| HistoryError::Corrupt("truncated minute bundle payload".to_owned()))?;
        *cursor += 1;
        if shift == 126 && byte > 3 {
            return Err(HistoryError::Corrupt("overlong u128 uleb128 in minute bundle".to_owned()));
        }
        if byte == 0 {
            return Err(HistoryError::Corrupt("non-canonical u128 uleb128 in minute bundle".to_owned()));
        }
        result |= u128::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result);
        }
        shift += 7;
    }
}

#[cfg(test)]
pub(super) fn compress_raw_for_test(raw: &[u8]) -> Vec<u8> {
    let compressed = zstd::bulk::compress(raw, ZSTD_LEVEL).unwrap();
    let mut out = Vec::with_capacity(1 + compressed.len());
    out.push(BUNDLE_VERSION);
    out.extend_from_slice(&compressed);
    out
}

#[cfg(test)]
pub(super) fn synthetic_tick_day(day: KstDate, seed: u64, count: usize) -> MinuteDay {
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
        let traded_won = ((avg_price * u128::from(volume)) / 100) as u64;
        let ohlcv = Ohlcv::try_new(
            Price::from_centi(open).unwrap(),
            Price::from_centi(high).unwrap(),
            Price::from_centi(low).unwrap(),
            Price::from_centi(close).unwrap(),
            Volume(volume),
        )
        .unwrap();
        bars.push(MinuteBar::new(MinuteOfDay::new(minute).unwrap(), ohlcv, traded_won));
        price = close;
        minute += 1 + u16::from(((next() >> 40) % 5) == 0);
        if minute >= 930 {
            break;
        }
    }
    MinuteDay::new(day, bars).unwrap()
}
