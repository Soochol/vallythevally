use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{BufRead, BufReader, ErrorKind};
use std::path::{Path, PathBuf};

use domain::{KstDate, StockCode};
use hoga_format::{Span, Stream, StreamKind};
use serde::Deserialize;
use serde_json::{Map, Value};
use zstd::stream::read::Decoder;

use crate::api;
use crate::clock::kst;
use crate::shared_data::{FlowCursor, flow_folder, live_quote_stock_keys};

use super::live;
use super::span::{SPAN_MINUTES, clamp_i32_range, ms_of_day, parse_hhmmss_i64};

const MS_PER_MINUTE: i64 = 60_000;
const MS_PER_DAY: i64 = 86_400_000;
const RAW_SUFFIX: &str = ".jsonl.zst";

#[derive(Deserialize)]
struct PlanFile {
    #[serde(default)]
    keys: Vec<PlanKey>,
}

#[derive(Deserialize)]
struct PlanKey {
    name: String,
    #[serde(default)]
    stocks: Vec<String>,
}

#[derive(Deserialize)]
struct RawWireLine {
    recv_ms: i64,
    msg: Option<Value>,
}

struct LiveProgramMinute {
    recv_ms: i64,
    net_qty: i64,
    net_amt_million: i64,
}

pub(super) fn read_live_meta(
    data_dir: &Path,
    shared_dir: &Path,
    stock: StockCode,
    date: KstDate,
    date_str: &str,
) -> Result<api::BookReplayMeta, String> {
    let day = live::read_live_day(shared_dir, stock, date, date_str)?;
    let keys = candidate_keys(data_dir, shared_dir, date_str, stock.as_str());
    let raw_span_minutes = list_raw_span_minutes(data_dir, date_str, &keys);
    let resolution = if day.coverage == api::BookReplayCoverage::Collected && !raw_span_minutes.is_empty() {
        api::BookReplayResolution::Tick
    } else {
        api::BookReplayResolution::MinuteOnly
    };

    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    let last_covered = day.covered.last().map(|range| range[1]);
    let program_by_min = if day.coverage == api::BookReplayCoverage::Collected
        && let Some(last) = last_covered
    {
        read_live_program_by_min(shared_dir, date_str, stock.as_str(), day_start_ms, last)
    } else {
        BTreeMap::new()
    };

    let mut book_by_min: BTreeMap<u32, &api::BookReplayBook> = BTreeMap::new();
    for book in &day.books {
        book_by_min.insert(book.minute, book);
    }
    let mut trades_by_min: BTreeMap<u32, Vec<(u64, i64)>> = BTreeMap::new();
    for &(minute, _sec, price, signed_qty) in &day.trades {
        trades_by_min.entry(minute).or_default().push((price, signed_qty));
    }

    let mut active_minutes: BTreeSet<u32> = BTreeSet::new();
    active_minutes.extend(book_by_min.keys().copied());
    active_minutes.extend(trades_by_min.keys().copied());
    active_minutes.extend(program_by_min.keys().copied());

    let mut minutes = Vec::with_capacity(active_minutes.len());
    let mut cum_vol: u64 = 0;
    let mut cum_val: u64 = 0;
    let mut cum_buy_qty: u64 = 0;
    let mut cum_sell_qty: u64 = 0;
    let mut day_open: Option<u64> = None;
    let mut day_high: Option<u64> = None;
    let mut day_low: Option<u64> = None;

    for minute in active_minutes {
        let book = book_by_min.get(&minute).copied();
        let trades = trades_by_min.get(&minute);
        let program = program_by_min.get(&minute);
        let mut open: Option<u64> = None;
        let mut high: Option<u64> = None;
        let mut low: Option<u64> = None;
        let mut close: Option<u64> = None;
        let mut vol: u64 = 0;
        let mut val: u64 = 0;
        let mut buy_qty: u64 = 0;
        let mut sell_qty: u64 = 0;

        if let Some(list) = trades {
            for &(price, signed_qty) in list {
                let qty = signed_qty.unsigned_abs();
                if open.is_none() {
                    open = Some(price);
                }
                high = Some(high.map_or(price, |prev| prev.max(price)));
                low = Some(low.map_or(price, |prev| prev.min(price)));
                close = Some(price);
                vol = vol.saturating_add(qty);
                val = val.saturating_add(price.saturating_mul(qty));
                if signed_qty > 0 {
                    buy_qty = buy_qty.saturating_add(qty);
                } else if signed_qty < 0 {
                    sell_qty = sell_qty.saturating_add(qty);
                }
            }
        }

        cum_vol = cum_vol.saturating_add(vol);
        cum_val = cum_val.saturating_add(val);
        cum_buy_qty = cum_buy_qty.saturating_add(buy_qty);
        cum_sell_qty = cum_sell_qty.saturating_add(sell_qty);
        if day_open.is_none() {
            day_open = open;
        }
        if let Some(h) = high {
            day_high = Some(day_high.map_or(h, |prev| prev.max(h)));
        }
        if let Some(l) = low {
            day_low = Some(day_low.map_or(l, |prev| prev.min(l)));
        }

        let single_price = book.is_some_and(|b| !b.asks.is_empty() && !b.bids.is_empty() && b.asks.len() <= 3 && b.bids.len() <= 3);

        minutes.push(api::BookReplayMinuteCheckpoint {
            minute,
            open,
            high,
            low,
            close,
            volume: vol,
            cum_vol,
            cum_val,
            cum_buy_qty,
            cum_sell_qty,
            day_open,
            day_high,
            day_low,
            total_ask: book.map(|b| b.total_ask),
            total_bid: book.map(|b| b.total_bid),
            program_net_qty: program.map(|p| p.net_qty),
            program_net_amt_million: program.map(|p| p.net_amt_million),
            single_price,
        });
    }

    let spans = raw_span_minutes
        .into_iter()
        .map(|start_minute| api::BookReplaySpanSummary {
            start_minute,
            book_rows: 1,
            trade_rows: 1,
            program_rows: u32::from(
                program_by_min
                    .range(start_minute..start_minute + u32::from(SPAN_MINUTES))
                    .next()
                    .is_some(),
            ),
        })
        .collect();

    Ok(api::BookReplayMeta {
        symbol: day.symbol,
        date: day.date,
        coverage: day.coverage,
        resolution,
        span_minutes: u32::from(SPAN_MINUTES),
        previous_close: day.previous_close,
        venue_scope: None,
        covered: day.covered,
        gaps_ms: Vec::new(),
        spans,
        minutes,
    })
}

pub(super) fn read_live_span(
    data_dir: &Path,
    shared_dir: &Path,
    date: KstDate,
    date_u32: u32,
    date_str: &str,
    stock_code: &str,
    start_minute: u16,
) -> Result<Option<Span>, String> {
    let keys = candidate_keys(data_dir, shared_dir, date_str, stock_code);
    let span_files = find_span_files(data_dir, date_str, &keys, start_minute);
    let earlier_spans: Vec<u16> = list_raw_span_minutes(data_dir, date_str, &keys)
        .into_iter()
        .filter(|&minute| minute < u32::from(start_minute))
        .map(|minute| minute as u16)
        .rev()
        .collect();

    if span_files.is_empty() && earlier_spans.is_empty() {
        return Ok(None);
    }

    let target_symbol = format!("{stock_code}_AL");
    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    let from_ms = day_start_ms + i64::from(start_minute) * MS_PER_MINUTE;
    let to_ms = from_ms + i64::from(SPAN_MINUTES) * MS_PER_MINUTE;

    let mut carry_book: Option<(i64, Vec<i64>)> = None;
    let mut carry_program: Option<(i64, Vec<i64>)> = None;
    for prev_minute in earlier_spans {
        let prev_files = find_span_files(data_dir, date_str, &keys, prev_minute);
        for path in &prev_files {
            scan_raw_file(path, &target_symbol, day_start_ms, |kind, recv_ms, row| {
                if recv_ms >= from_ms {
                    return;
                }
                match kind {
                    StreamKind::Book if carry_book.as_ref().is_none_or(|(best_ms, _)| recv_ms >= *best_ms) => {
                        carry_book = Some((recv_ms, row));
                    }
                    StreamKind::Program if carry_program.as_ref().is_none_or(|(best_ms, _)| recv_ms >= *best_ms) => {
                        carry_program = Some((recv_ms, row));
                    }
                    _ => {}
                }
            });
        }
        if carry_book.is_some() && carry_program.is_some() {
            break;
        }
    }

    let mut book_rows: Vec<(i64, Vec<i64>)> = Vec::new();
    let mut trade_rows: Vec<(i64, Vec<i64>)> = Vec::new();
    let mut program_rows: Vec<(i64, Vec<i64>)> = Vec::new();
    if let Some(entry) = carry_book {
        book_rows.push(entry);
    }
    if let Some(entry) = carry_program {
        program_rows.push(entry);
    }

    for path in &span_files {
        scan_raw_file(path, &target_symbol, day_start_ms, |kind, recv_ms, row| {
            if recv_ms < from_ms || recv_ms >= to_ms {
                return;
            }
            match kind {
                StreamKind::Book => book_rows.push((recv_ms, row)),
                StreamKind::Trades => trade_rows.push((recv_ms, row)),
                StreamKind::Program => program_rows.push((recv_ms, row)),
                _ => {}
            }
        });
    }

    book_rows.sort_by_key(|(recv_ms, _)| *recv_ms);
    trade_rows.sort_by_key(|(recv_ms, _)| *recv_ms);
    program_rows.sort_by_key(|(recv_ms, _)| *recv_ms);

    let mut streams = Vec::new();
    if let Some(stream) = rows_to_stream(StreamKind::Book, &book_rows) {
        streams.push(stream);
    }
    if let Some(stream) = rows_to_stream(StreamKind::Trades, &trade_rows) {
        streams.push(stream);
    }
    if let Some(stream) = rows_to_stream(StreamKind::Program, &program_rows) {
        streams.push(stream);
    }

    Ok(Some(Span {
        date: date_u32,
        start_minute,
        length_minutes: SPAN_MINUTES,
        symbol: target_symbol,
        streams,
    }))
}

fn read_live_program_by_min(
    shared_dir: &Path,
    date_str: &str,
    stock_code: &str,
    day_start_ms: i64,
    last_covered: u32,
) -> BTreeMap<u32, LiveProgramMinute> {
    let mut by_min: BTreeMap<u32, LiveProgramMinute> = BTreeMap::new();
    let folder = flow_folder(shared_dir, date_str, "0w", stock_code);
    let Ok(entries) = std::fs::read_dir(&folder) else { return by_min };
    let day_end_ms = day_start_ms + MS_PER_DAY;
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            (name.ends_with(".flow") && entry.file_type().ok()?.is_file()).then_some(entry.path())
        })
        .collect();
    paths.sort();
    for path in paths {
        let mut cursor = FlowCursor::new(path);
        let Ok(blocks) = cursor.read_new() else { continue };
        for block in blocks {
            let idx_sell_qty = block.description.fids.iter().position(|&f| f == 202);
            let idx_sell_amt = block.description.fids.iter().position(|&f| f == 204);
            let idx_buy_qty = block.description.fids.iter().position(|&f| f == 206);
            let idx_buy_amt = block.description.fids.iter().position(|&f| f == 208);
            let idx_net_qty = block.description.fids.iter().position(|&f| f == 210);
            let idx_net_amt = block.description.fids.iter().position(|&f| f == 212);
            for row in block.rows {
                if row.recv_ms < day_start_ms || row.recv_ms >= day_end_ms {
                    continue;
                }
                let minute = ((row.recv_ms - day_start_ms) / MS_PER_MINUTE) as u32;
                if minute > last_covered {
                    continue;
                }
                let val = |idx: Option<usize>| -> Option<i64> {
                    parse_signed_text(row.values.get(idx?)?.as_deref()?)
                };
                let net_qty = match (val(idx_buy_qty), val(idx_sell_qty)) {
                    (Some(buy), Some(sell)) => buy.saturating_sub(sell),
                    _ => match val(idx_net_qty) {
                        Some(net) => net,
                        None => continue,
                    },
                };
                let net_amt_million = match (val(idx_buy_amt), val(idx_sell_amt)) {
                    (Some(buy), Some(sell)) => buy.saturating_sub(sell),
                    _ => val(idx_net_amt).unwrap_or(0),
                };
                if by_min.get(&minute).is_none_or(|prev| row.recv_ms >= prev.recv_ms) {
                    by_min.insert(
                        minute,
                        LiveProgramMinute {
                            recv_ms: row.recv_ms,
                            net_qty,
                            net_amt_million,
                        },
                    );
                }
            }
        }
    }
    by_min
}

fn parse_signed_text(raw: &str) -> Option<i64> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    match text.strip_prefix('-') {
        Some(rest) => rest.trim_start().parse::<i64>().ok().map(|v| -v),
        None => text.strip_prefix('+').unwrap_or(text).trim_start().parse::<i64>().ok(),
    }
}

fn candidate_keys(data_dir: &Path, shared_dir: &Path, date_str: &str, stock_code: &str) -> Vec<String> {
    let mut keys: BTreeSet<String> = BTreeSet::new();
    let plan_path = data_dir.join("plan").join(format!("{date_str}.json"));
    if let Ok(bytes) = std::fs::read(&plan_path)
        && let Ok(plan) = serde_json::from_slice::<PlanFile>(&bytes)
    {
        for share in plan.keys {
            if share.stocks.iter().any(|s| s == stock_code) {
                keys.insert(share.name);
            }
        }
    }
    if let Ok(live_keys) = live_quote_stock_keys(shared_dir, date_str, stock_code) {
        for (name, _) in live_keys {
            keys.insert(name);
        }
    }
    keys.into_iter().collect()
}

fn list_raw_span_minutes(data_dir: &Path, date_str: &str, keys: &[String]) -> Vec<u32> {
    let mut minutes = BTreeSet::new();
    let raw_day = data_dir.join("raw").join(date_str);
    let folders: Vec<PathBuf> = if keys.is_empty() {
        vec![raw_day]
    } else {
        keys.iter().map(|key| raw_day.join(key)).collect()
    };
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            if let Some(start_min) = parse_raw_span_start_minute(&name) {
                minutes.insert(start_min);
            }
        }
    }
    minutes.into_iter().collect()
}

fn find_span_files(data_dir: &Path, date_str: &str, keys: &[String], start_minute: u16) -> Vec<PathBuf> {
    let prefix = format!("{:02}{:02}-", start_minute / 60, start_minute % 60);
    let raw_day = data_dir.join("raw").join(date_str);
    let folders: Vec<PathBuf> = if keys.is_empty() {
        vec![raw_day]
    } else {
        keys.iter().map(|key| raw_day.join(key)).collect()
    };
    let mut files = Vec::new();
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            if name.starts_with(&prefix) && name.ends_with(RAW_SUFFIX) {
                files.push(entry.path());
            }
        }
    }
    files.sort();
    files
}

fn parse_raw_span_start_minute(file_name: &str) -> Option<u32> {
    if !file_name.ends_with(RAW_SUFFIX) {
        return None;
    }
    let bytes = file_name.as_bytes();
    if bytes.len() < 5 || bytes[4] != b'-' || !bytes[..4].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let hour = u32::from(bytes[0] - b'0') * 10 + u32::from(bytes[1] - b'0');
    let minute = u32::from(bytes[2] - b'0') * 10 + u32::from(bytes[3] - b'0');
    if hour >= 24 || minute >= 60 {
        return None;
    }
    let total = hour * 60 + minute;
    total.is_multiple_of(u32::from(SPAN_MINUTES)).then_some(total)
}

fn scan_raw_file(
    path: &Path,
    target_symbol: &str,
    day_start_ms: i64,
    mut on_row: impl FnMut(StreamKind, i64, Vec<i64>),
) {
    let Ok(file) = File::open(path) else { return };
    let Ok(decoder) = Decoder::new(file) else { return };
    let mut reader = BufReader::new(decoder);
    let needle = format!("\"{target_symbol}\"");
    let mut buf = Vec::with_capacity(4096);
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => break,
            Ok(_) => {}
            Err(err) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(_) => break,
        }
        let Ok(line_str) = std::str::from_utf8(&buf) else { continue };
        if !line_str.contains(&needle) {
            continue;
        }
        let Ok(wire) = serde_json::from_str::<RawWireLine>(line_str) else { continue };
        let Some(msg) = wire.msg else { continue };
        if msg.get("trnm").and_then(Value::as_str) != Some("REAL") {
            continue;
        }
        let Some(entries) = msg.get("data").and_then(Value::as_array) else { continue };
        let rel_ms = ms_of_day(wire.recv_ms, day_start_ms);
        for entry in entries {
            if entry.get("item").and_then(Value::as_str) != Some(target_symbol) {
                continue;
            }
            let Some(real_type) = entry.get("type").and_then(Value::as_str) else { continue };
            let Some(values) = entry.get("values").and_then(Value::as_object) else { continue };
            match real_type {
                "0D" => {
                    if let Some(row) = parse_book_row(rel_ms, wire.recv_ms, day_start_ms, values) {
                        on_row(StreamKind::Book, wire.recv_ms, row);
                    }
                }
                "0B" => {
                    if let Some(row) = parse_trade_row(rel_ms, wire.recv_ms, day_start_ms, values) {
                        on_row(StreamKind::Trades, wire.recv_ms, row);
                    }
                }
                "0w" => {
                    if let Some(row) = parse_program_row(rel_ms, wire.recv_ms, day_start_ms, values) {
                        on_row(StreamKind::Program, wire.recv_ms, row);
                    }
                }
                _ => {}
            }
        }
    }
}

fn fid_text<'a>(values: &'a Map<String, Value>, fid: &str) -> Option<&'a str> {
    values.get(fid).and_then(Value::as_str).map(str::trim)
}

fn fid_price(values: &Map<String, Value>, fid: &str) -> i64 {
    let Some(text) = fid_text(values, fid) else { return 0 };
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text).trim_start();
    clamp_i32_range(digits.parse::<i64>().unwrap_or(0).abs())
}

fn fid_signed(values: &Map<String, Value>, fid: &str) -> i64 {
    let Some(text) = fid_text(values, fid) else { return 0 };
    let val = match text.strip_prefix('-') {
        Some(rest) => -rest.trim_start().parse::<i64>().unwrap_or(0),
        None => text.strip_prefix('+').unwrap_or(text).trim_start().parse::<i64>().unwrap_or(0),
    };
    clamp_i32_range(val)
}

fn parse_book_row(rel_ms: i64, recv_ms: i64, day_start_ms: i64, values: &Map<String, Value>) -> Option<Vec<i64>> {
    let mut row = Vec::with_capacity(44);
    row.push(rel_ms);
    row.push(parse_hhmmss_i64(fid_text(values, "21"), recv_ms, day_start_ms));
    for fid in 41..=50 {
        row.push(fid_price(values, &fid.to_string()));
    }
    for fid in 51..=60 {
        row.push(fid_price(values, &fid.to_string()));
    }
    for fid in 61..=70 {
        row.push(fid_signed(values, &fid.to_string()).max(0));
    }
    for fid in 71..=80 {
        row.push(fid_signed(values, &fid.to_string()).max(0));
    }
    row.push(fid_signed(values, "121").max(0));
    row.push(fid_signed(values, "125").max(0));
    Some(row)
}

fn parse_trade_row(rel_ms: i64, recv_ms: i64, day_start_ms: i64, values: &Map<String, Value>) -> Option<Vec<i64>> {
    let qty = fid_signed(values, "15");
    if qty == 0 {
        return None;
    }
    let price = fid_price(values, "10");
    if price == 0 {
        return None;
    }
    let venue = match fid_text(values, "9081") {
        Some("KRX") => 1,
        Some("NXT") => 2,
        _ => 0,
    };
    Some(vec![
        rel_ms,
        parse_hhmmss_i64(fid_text(values, "20"), recv_ms, day_start_ms),
        price,
        qty,
        venue,
    ])
}

fn parse_program_row(rel_ms: i64, recv_ms: i64, day_start_ms: i64, values: &Map<String, Value>) -> Option<Vec<i64>> {
    Some(vec![
        rel_ms,
        parse_hhmmss_i64(fid_text(values, "20"), recv_ms, day_start_ms),
        fid_signed(values, "202"),
        fid_signed(values, "204"),
        fid_signed(values, "206"),
        fid_signed(values, "208"),
    ])
}

fn rows_to_stream(kind: StreamKind, rows: &[(i64, Vec<i64>)]) -> Option<Stream> {
    if rows.is_empty() {
        return None;
    }
    let col_count = kind.columns().len();
    let mut columns: Vec<Vec<i64>> = (0..col_count).map(|_| Vec::with_capacity(rows.len())).collect();
    for (_, row) in rows {
        if row.len() != col_count {
            continue;
        }
        for (col, &val) in columns.iter_mut().zip(row.iter()) {
            col.push(val);
        }
    }
    if columns[0].is_empty() {
        return None;
    }
    Some(Stream { kind, columns })
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn write_zst_lines(path: &Path, lines: &[String]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let file = File::create(path).unwrap();
        let mut enc = zstd::stream::write::Encoder::new(file, 3).unwrap();
        for line in lines {
            enc.write_all(line.as_bytes()).unwrap();
            enc.write_all(b"\n").unwrap();
        }
        enc.finish().unwrap();
    }

    #[test]
    fn parses_live_five_minute_raw_span_with_carry_forward_and_ignores_other_symbols() {
        let tmp = tempfile::tempdir().unwrap();
        let date = KstDate::new(2026, 11, 26).unwrap();
        let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
        std::fs::create_dir_all(tmp.path().join("plan")).unwrap();
        std::fs::write(
            tmp.path().join("plan").join("20261126.json"),
            r#"{"format_version":1,"keys":[{"name":"k1","stocks":["005930","000660"]}]}"#,
        )
        .unwrap();

        let prev_ms = day_start_ms + 544 * 60_000 + 55_000;
        let cur_book_ms = day_start_ms + 545 * 60_000 + 1_200;
        let cur_trade_ms = day_start_ms + 545 * 60_000 + 1_500;

        write_zst_lines(
            &tmp.path().join("raw/20261126/k1/0900-000.jsonl.zst"),
            &[format!(
                r#"{{"recv_ms":{prev_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0D","item":"005930_AL","values":{{"21":"090455","41":"+71100","51":"+71000","61":"100","71":"200","121":"100","125":"200"}}}}]}}}}"#
            )],
        );
        write_zst_lines(
            &tmp.path().join("raw/20261126/k1/0905-000.jsonl.zst"),
            &[
                format!(
                    r#"{{"recv_ms":{cur_book_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0D","item":"000660_AL","values":{{"21":"090501","41":"180000"}}}},{{"type":"0D","item":"005930_AL","values":{{"21":"090501","41":"+71200","51":"+71100","61":"300","71":"400","121":"300","125":"400"}}}}]}}}}"#
                ),
                format!(
                    r#"{{"recv_ms":{cur_trade_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0B","item":"005930_AL","values":{{"20":"090501","10":"+71200","15":"+45","9081":"KRX"}}}}]}}}}"#
                ),
            ],
        );

        let shared = tmp.path().join("shared");
        let span = read_live_span(tmp.path(), &shared, date, 20261126, "20261126", "005930", 545)
            .unwrap()
            .expect("raw span should decode");
        let encoded = hoga_format::encode(&span).unwrap();
        let decoded = hoga_format::decode(&encoded).unwrap();

        let books = decoded.stream(StreamKind::Book).unwrap();
        assert_eq!(books.rows(), 2);
        assert_eq!(books.column("ask_px1").unwrap(), &[71_100, 71_200]);
        assert_eq!(books.column("ask_qty1").unwrap(), &[100, 300]);

        let trades = decoded.stream(StreamKind::Trades).unwrap();
        assert_eq!(trades.rows(), 1);
        assert_eq!(trades.column("price").unwrap(), &[71_200]);
        assert_eq!(trades.column("qty").unwrap(), &[45]);
        assert_eq!(trades.column("venue").unwrap(), &[1]);
    }

    #[test]
    fn read_live_span_looks_back_beyond_five_minutes_and_sorts_multi_key_rows_by_recv_ms() {
        let tmp = tempfile::tempdir().unwrap();
        let date = KstDate::new(2026, 11, 26).unwrap();
        let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
        std::fs::create_dir_all(tmp.path().join("plan")).unwrap();
        std::fs::write(
            tmp.path().join("plan").join("20261126.json"),
            r#"{"format_version":1,"keys":[{"name":"k1","stocks":["005930"]},{"name":"k2","stocks":["005930"]}]}"#,
        )
        .unwrap();

        let old_book_ms = day_start_ms + 540 * 60_000 + 20_000;
        let old_prog_ms = day_start_ms + 540 * 60_000 + 30_000;
        let cur_late_ms = day_start_ms + 555 * 60_000 + 5_000;
        let cur_early_ms = day_start_ms + 555 * 60_000 + 2_000;

        write_zst_lines(
            &tmp.path().join("raw/20261126/k1/0900-000.jsonl.zst"),
            &[
                format!(
                    r#"{{"recv_ms":{old_book_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0D","item":"005930_AL","values":{{"21":"090020","41":"+70100","51":"+70000","61":"50","71":"60","121":"50","125":"60"}}}}]}}}}"#
                ),
                format!(
                    r#"{{"recv_ms":{old_prog_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0w","item":"005930_AL","values":{{"20":"090030","202":"100","204":"7","206":"500","208":"35"}}}}]}}}}"#
                ),
            ],
        );
        write_zst_lines(
            &tmp.path().join("raw/20261126/k1/0915-000.jsonl.zst"),
            &[
                format!(
                    r#"{{"recv_ms":{cur_late_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0D","item":"005930_AL","values":{{"21":"091505","41":"+70500","51":"+70400","61":"90","71":"95","121":"90","125":"95"}}}},{{"type":"0B","item":"005930_AL","values":{{"20":"091505","10":"+70500","15":"+20","9081":"KRX"}}}}]}}}}"#
                ),
            ],
        );
        write_zst_lines(
            &tmp.path().join("raw/20261126/k2/0915-000.jsonl.zst"),
            &[
                format!(
                    r#"{{"recv_ms":{cur_early_ms},"msg":{{"trnm":"REAL","data":[{{"type":"0D","item":"005930_AL","values":{{"21":"091502","41":"+70300","51":"+70200","61":"70","71":"80","121":"70","125":"80"}}}},{{"type":"0B","item":"005930_AL","values":{{"20":"091502","10":"+70300","15":"+10","9081":"NXT"}}}}]}}}}"#
                ),
            ],
        );

        let shared = tmp.path().join("shared");
        let span = read_live_span(tmp.path(), &shared, date, 20261126, "20261126", "005930", 555)
            .unwrap()
            .expect("raw span should carry forward across empty spans");
        let encoded = hoga_format::encode(&span).unwrap();
        let decoded = hoga_format::decode(&encoded).unwrap();

        let books = decoded.stream(StreamKind::Book).unwrap();
        assert_eq!(books.column("ask_px1").unwrap(), &[70_100, 70_300, 70_500]);
        assert_eq!(
            books.column("recv_ms").unwrap(),
            &[540 * 60_000 + 20_000, 555 * 60_000 + 2_000, 555 * 60_000 + 5_000]
        );

        let trades = decoded.stream(StreamKind::Trades).unwrap();
        assert_eq!(trades.column("price").unwrap(), &[70_300, 70_500]);
        assert_eq!(trades.column("recv_ms").unwrap(), &[555 * 60_000 + 2_000, 555 * 60_000 + 5_000]);

        let program = decoded.stream(StreamKind::Program).unwrap();
        assert_eq!(program.rows(), 1);
        assert_eq!(program.column("buy_qty").unwrap(), &[500]);
        assert_eq!(program.column("sell_qty").unwrap(), &[100]);
    }

    #[test]
    fn read_live_meta_populates_end_of_minute_checkpoints_and_program_net_qty() {
        use crate::shared_data::{
            DataKind, FeedWriter, FlowDescription, FlowRow, FlowWriter, Header, Ladder, LevelQty, LiveQuoteWriter, QuoteMinute, TradeMinuteLine, VenueQuote, flow_links_path, flow_path,
            trade_minute_path,
        };

        let tmp = tempfile::tempdir().unwrap();
        let date = KstDate::new(2026, 11, 26).unwrap();
        let date_str = "20261126";
        let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
        let shared = tmp.path().join("shared");

        let mut quote_writer = LiveQuoteWriter::open(&shared, date_str, "k1", 1).unwrap();
        let ladder = Ladder { asks: vec![LevelQty(71_100, 100)], bids: vec![LevelQty(71_000, 120)] };
        quote_writer
            .append_minute(
                "005930",
                &QuoteMinute {
                    minute: 540,
                    close_sec: 540 * 60 + 59,
                    single_price: false,
                    combined: VenueQuote { close: ladder.clone(), peak: ladder.clone(), price_max: ladder },
                    krx: VenueQuote::default(),
                    nxt: VenueQuote::default(),
                },
            )
            .unwrap();

        let links_path = flow_links_path(&shared, date_str, "k1");
        std::fs::create_dir_all(links_path.parent().unwrap()).unwrap();
        let links = format!(
            "{{\"t\":{},\"event\":\"live\"}}\n{{\"t\":{},\"event\":\"alive\"}}\n",
            day_start_ms + 539 * 60_000,
            day_start_ms + 546 * 60_000
        );
        std::fs::write(links_path, links).unwrap();

        let mut trade_writer = FeedWriter::open_at(
            &trade_minute_path(&shared, date_str, "k1", "005930"),
            Header::new(DataKind::TradeMinute, date, 1, 1, Vec::new()),
        )
        .unwrap();
        trade_writer
            .append(&TradeMinuteLine {
                minute: 540,
                trades: vec![(540 * 60 + 10, 71_000, 100), (540 * 60 + 20, 71_200, -40)],
            })
            .unwrap();

        let mut flow_writer = FlowWriter::open(
            &flow_path(&shared, date_str, "0w", "005930", "k1"),
            FlowDescription::new("0w", "005930", date_str, "k1", &[20, 202, 204, 206, 208]),
        )
        .unwrap();
        flow_writer
            .append(&[
                FlowRow {
                    recv_ms: day_start_ms + 540 * 60_000 + 30_000,
                    values: vec![
                        Some("090030".into()),
                        Some("300".into()),
                        Some("21".into()),
                        Some("1500".into()),
                        Some("106".into()),
                    ],
                },
                FlowRow {
                    recv_ms: day_start_ms + 544 * 60_000 + 50_000,
                    values: vec![
                        Some("090450".into()),
                        Some("400".into()),
                        Some("28".into()),
                        Some("2000".into()),
                        Some("142".into()),
                    ],
                },
            ])
            .unwrap();

        let meta = read_live_meta(tmp.path(), &shared, StockCode::parse("005930").unwrap(), date, date_str).unwrap();
        let ck540 = meta.minutes.iter().find(|m| m.minute == 540).unwrap();
        assert_eq!(ck540.cum_vol, 140);
        assert_eq!(ck540.cum_val, 71_000 * 100 + 71_200 * 40);
        assert_eq!(ck540.cum_buy_qty, 100);
        assert_eq!(ck540.cum_sell_qty, 40);
        assert_eq!(ck540.day_open, Some(71_000));
        assert_eq!(ck540.day_high, Some(71_200));
        assert_eq!(ck540.day_low, Some(71_000));
        assert_eq!(ck540.program_net_qty, Some(1_200));
        assert_eq!(ck540.program_net_amt_million, Some(85));

        let ck544 = meta.minutes.iter().find(|m| m.minute == 544).unwrap();
        assert_eq!(ck544.cum_vol, 140);
        assert_eq!(ck544.program_net_qty, Some(1_600));
        assert_eq!(ck544.program_net_amt_million, Some(114));
    }
}
