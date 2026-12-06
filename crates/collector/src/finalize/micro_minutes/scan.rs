use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::Path;

use arrow_array::{Array, Int64Array, StringArray};
use domain::StockCode;
use server::market_source::stream::TradeSide;
use server::micro_series::is_foreign_broker_name;
use server::shared_data::micro_minutes::{DayBounds, ProgramMinuteSummary, StockMinuteFolder, parse_hhmmss};

use super::super::daily_micro::{bool_col, int64_col, projected_reader, string_col};
use super::super::merge::into_io;
use super::super::schema::{RECV_MS_COLUMN, SYMBOL_COLUMN};
use crate::protocol::STOCK_ITEM_SUFFIX;

const TRADE_TYPE: &str = "0B";
const PROGRAM_TYPE: &str = "0w";
const BROKER_TYPE: &str = "0F";
const BROKER_RANKS: usize = 5;

const SELL_NAME_COLS: [&str; BROKER_RANKS] = ["f141", "f142", "f143", "f144", "f145"];
const SELL_CODE_COLS: [&str; BROKER_RANKS] = ["f146", "f147", "f148", "f149", "f150"];
const SELL_QTY_COLS: [&str; BROKER_RANKS] = ["f161", "f162", "f163", "f164", "f165"];
const BUY_NAME_COLS: [&str; BROKER_RANKS] = ["f151", "f152", "f153", "f154", "f155"];
const BUY_CODE_COLS: [&str; BROKER_RANKS] = ["f156", "f157", "f158", "f159", "f160"];
const BUY_QTY_COLS: [&str; BROKER_RANKS] = ["f171", "f172", "f173", "f174", "f175"];

struct BrokerMinuteLatest {
    top5_recv_ms: i64,
    top5_foreign_net_qty: i64,
    foreign_est: Option<(i64, i64)>,
}

pub(super) fn collect_raw_bucket_names(day_store: &Path, raw_buckets: usize) -> io::Result<Vec<String>> {
    let mut names = BTreeSet::new();
    for type_code in [TRADE_TYPE, PROGRAM_TYPE, BROKER_TYPE] {
        let folder = day_store.join(type_code);
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        for entry in entries {
            let entry = entry?;
            if let Some(name) = entry.file_name().to_str()
                && let Some(stem) = name.strip_suffix(".parquet")
                && let Ok(bucket) = stem.parse::<usize>()
                && bucket < raw_buckets
                && name == format!("{bucket:03}.parquet")
                && entry.path().is_file()
            {
                names.insert(name.to_owned());
            }
        }
    }
    Ok(names.into_iter().collect())
}

pub(super) fn scan_bucket_types(
    day_store: &Path,
    file_name: &str,
    bounds: &DayBounds,
    allowed_stocks: &BTreeSet<String>,
    stocks: &mut BTreeMap<String, StockMinuteFolder>,
) -> io::Result<()> {
    let trade_path = day_store.join(TRADE_TYPE).join(file_name);
    if trade_path.is_file() {
        scan_trades_file(&trade_path, bounds, allowed_stocks, stocks)?;
    }

    let program_path = day_store.join(PROGRAM_TYPE).join(file_name);
    if program_path.is_file() {
        scan_programs_file(&program_path, bounds, allowed_stocks, stocks)?;
    }

    let broker_path = day_store.join(BROKER_TYPE).join(file_name);
    if broker_path.is_file() {
        scan_brokers_file(&broker_path, bounds, allowed_stocks, stocks)?;
    }
    Ok(())
}

fn scan_trades_file(
    path: &Path,
    bounds: &DayBounds,
    allowed_stocks: &BTreeSet<String>,
    stocks: &mut BTreeMap<String, StockMinuteFolder>,
) -> io::Result<()> {
    let reader = projected_reader(path, &[SYMBOL_COLUMN, RECV_MS_COLUMN, "f20", "f10", "f15", "f15_plus"])?;
    for batch in reader {
        let batch = batch.map_err(into_io)?;
        let Some(symbols) = string_col(&batch, SYMBOL_COLUMN) else { continue };
        let Some(recvs) = int64_col(&batch, RECV_MS_COLUMN) else { continue };
        let Some(times) = string_col(&batch, "f20") else { continue };
        let Some(prices) = int64_col(&batch, "f10") else { continue };
        let Some(qtys) = int64_col(&batch, "f15") else { continue };
        let plus_col = bool_col(&batch, "f15_plus");

        for row in 0..batch.num_rows() {
            if symbols.is_null(row) || recvs.is_null(row) || times.is_null(row) || prices.is_null(row) || qtys.is_null(row) {
                continue;
            }
            if !bounds.contains_ms(recvs.value(row)) {
                continue;
            }
            let Some(code) = allowed_stock_code(symbols.value(row), allowed_stocks) else { continue };
            let price_won = prices.value(row).unsigned_abs();
            if price_won == 0 {
                continue;
            }
            let signed_qty = qtys.value(row);
            if signed_qty == 0 {
                continue;
            }
            let has_plus = plus_col.is_some_and(|col| !col.is_null(row) && col.value(row));
            let side = if has_plus {
                if signed_qty < 0 {
                    continue;
                }
                Some(TradeSide::Buy)
            } else if signed_qty < 0 {
                Some(TradeSide::Sell)
            } else {
                None
            };
            let Some(hhmmss) = parse_hhmmss(times.value(row)) else { continue };
            let minute_idx = bounds.minute_from_hhmmss(hhmmss);
            folder_mut(stocks, code).add_tick(minute_idx, price_won, signed_qty.unsigned_abs(), side);
        }
    }
    Ok(())
}

fn scan_programs_file(
    path: &Path,
    bounds: &DayBounds,
    allowed_stocks: &BTreeSet<String>,
    stocks: &mut BTreeMap<String, StockMinuteFolder>,
) -> io::Result<()> {
    let reader = projected_reader(path, &[SYMBOL_COLUMN, RECV_MS_COLUMN, "f20", "f204", "f208", "f210", "f212"])?;
    let mut latest: BTreeMap<String, BTreeMap<usize, (i64, ProgramMinuteSummary)>> = BTreeMap::new();
    for batch in reader {
        let batch = batch.map_err(into_io)?;
        let Some(symbols) = string_col(&batch, SYMBOL_COLUMN) else { continue };
        let Some(recvs) = int64_col(&batch, RECV_MS_COLUMN) else { continue };
        let Some(times) = string_col(&batch, "f20") else { continue };
        let sell_col = int64_col(&batch, "f204");
        let buy_col = int64_col(&batch, "f208");
        let net_qty_col = int64_col(&batch, "f210");
        let net_amt_col = int64_col(&batch, "f212");

        for row in 0..batch.num_rows() {
            if symbols.is_null(row) || recvs.is_null(row) || times.is_null(row) {
                continue;
            }
            let recv_ms = recvs.value(row);
            if !bounds.contains_ms(recv_ms) {
                continue;
            }
            let Some(code) = allowed_stock_code(symbols.value(row), allowed_stocks) else { continue };
            let Some(hhmmss) = parse_hhmmss(times.value(row)) else { continue };
            let minute_idx = bounds.minute_from_hhmmss(hhmmss);
            let summary = ProgramMinuteSummary::from_raw(
                optional_i64(net_qty_col, row).unwrap_or(0),
                optional_i64(net_amt_col, row).unwrap_or(0),
                optional_i64(buy_col, row).map_or(0, i64::unsigned_abs),
                optional_i64(sell_col, row).map_or(0, i64::unsigned_abs),
            );
            let per_minute = latest_map_mut(&mut latest, code);
            match per_minute.get_mut(&minute_idx) {
                Some((last_ms, existing)) if recv_ms >= *last_ms => {
                    *last_ms = recv_ms;
                    *existing = summary;
                }
                Some(_) => {}
                None => {
                    per_minute.insert(minute_idx, (recv_ms, summary));
                }
            }
        }
    }
    for (code, per_minute) in latest {
        let folder = folder_mut(stocks, &code);
        for (minute_idx, (_, summary)) in per_minute {
            folder.set_program(minute_idx, summary);
        }
    }
    Ok(())
}

fn scan_brokers_file(
    path: &Path,
    bounds: &DayBounds,
    allowed_stocks: &BTreeSet<String>,
    stocks: &mut BTreeMap<String, StockMinuteFolder>,
) -> io::Result<()> {
    let mut columns = Vec::with_capacity(3 + BROKER_RANKS * 6);
    columns.push(SYMBOL_COLUMN);
    columns.push(RECV_MS_COLUMN);
    columns.push("f267");
    columns.extend_from_slice(&SELL_NAME_COLS);
    columns.extend_from_slice(&SELL_CODE_COLS);
    columns.extend_from_slice(&SELL_QTY_COLS);
    columns.extend_from_slice(&BUY_NAME_COLS);
    columns.extend_from_slice(&BUY_CODE_COLS);
    columns.extend_from_slice(&BUY_QTY_COLS);

    let reader = projected_reader(path, &columns)?;
    let mut latest: BTreeMap<String, BTreeMap<usize, BrokerMinuteLatest>> = BTreeMap::new();
    for batch in reader {
        let batch = batch.map_err(into_io)?;
        let Some(symbols) = string_col(&batch, SYMBOL_COLUMN) else { continue };
        let Some(recvs) = int64_col(&batch, RECV_MS_COLUMN) else { continue };
        let foreign_col = int64_col(&batch, "f267");
        let sell_names: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, SELL_NAME_COLS[i]));
        let sell_codes: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, SELL_CODE_COLS[i]));
        let sell_qtys: [Option<&Int64Array>; BROKER_RANKS] = std::array::from_fn(|i| int64_col(&batch, SELL_QTY_COLS[i]));
        let buy_names: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, BUY_NAME_COLS[i]));
        let buy_codes: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, BUY_CODE_COLS[i]));
        let buy_qtys: [Option<&Int64Array>; BROKER_RANKS] = std::array::from_fn(|i| int64_col(&batch, BUY_QTY_COLS[i]));

        for row in 0..batch.num_rows() {
            if symbols.is_null(row) || recvs.is_null(row) {
                continue;
            }
            let recv_ms = recvs.value(row);
            if !bounds.contains_ms(recv_ms) {
                continue;
            }
            let Some(code) = allowed_stock_code(symbols.value(row), allowed_stocks) else { continue };
            let Some(minute_idx) = bounds.minute_from_recv_ms(recv_ms) else { continue };

            let foreign_est = optional_i64(foreign_col, row);
            let buy_sum = sum_foreign_broker_side(&buy_codes, &buy_names, &buy_qtys, row);
            let sell_sum = sum_foreign_broker_side(&sell_codes, &sell_names, &sell_qtys, row);
            let top5_net = (buy_sum - sell_sum).clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
            let per_minute = latest_map_mut(&mut latest, code);
            match per_minute.get_mut(&minute_idx) {
                Some(existing) => {
                    if recv_ms >= existing.top5_recv_ms {
                        existing.top5_recv_ms = recv_ms;
                        existing.top5_foreign_net_qty = top5_net;
                    }
                    if let Some(est) = foreign_est
                        && existing.foreign_est.is_none_or(|(last_ms, _)| recv_ms >= last_ms)
                    {
                        existing.foreign_est = Some((recv_ms, est));
                    }
                }
                None => {
                    per_minute.insert(
                        minute_idx,
                        BrokerMinuteLatest {
                            top5_recv_ms: recv_ms,
                            top5_foreign_net_qty: top5_net,
                            foreign_est: foreign_est.map(|est| (recv_ms, est)),
                        },
                    );
                }
            }
        }
    }
    for (code, per_minute) in latest {
        let folder = folder_mut(stocks, &code);
        for (minute_idx, entry) in per_minute {
            folder.add_broker(minute_idx, entry.foreign_est.map(|(_, value)| value), entry.top5_foreign_net_qty);
        }
    }
    Ok(())
}

fn sum_foreign_broker_side(
    codes: &[Option<&StringArray>; BROKER_RANKS],
    names: &[Option<&StringArray>; BROKER_RANKS],
    qtys: &[Option<&Int64Array>; BROKER_RANKS],
    row: usize,
) -> i128 {
    let mut sum = 0i128;
    for rank in 0..BROKER_RANKS {
        let code = optional_str(codes[rank], row).map(str::trim).unwrap_or_default();
        let name = optional_str(names[rank], row).map(str::trim).unwrap_or_default();
        if code.is_empty() || name.is_empty() || !is_foreign_broker_name(name) {
            continue;
        }
        let qty = optional_i64(qtys[rank], row).map_or(0, i64::unsigned_abs);
        sum += i128::from(qty);
    }
    sum
}

fn allowed_stock_code<'a>(raw: &'a str, allowed_stocks: &BTreeSet<String>) -> Option<&'a str> {
    let code = raw.strip_suffix(STOCK_ITEM_SUFFIX)?;
    if StockCode::parse(code).is_err() || !allowed_stocks.contains(code) {
        return None;
    }
    Some(code)
}

fn folder_mut<'a>(stocks: &'a mut BTreeMap<String, StockMinuteFolder>, code: &str) -> &'a mut StockMinuteFolder {
    if !stocks.contains_key(code) {
        stocks.insert(code.to_owned(), StockMinuteFolder::new());
    }
    stocks.get_mut(code).expect("방금 넣은 종목 폴더가 있다")
}

fn latest_map_mut<'a, T>(map: &'a mut BTreeMap<String, BTreeMap<usize, T>>, code: &str) -> &'a mut BTreeMap<usize, T> {
    if !map.contains_key(code) {
        map.insert(code.to_owned(), BTreeMap::new());
    }
    map.get_mut(code).expect("방금 넣은 종목 맵이 있다")
}

fn optional_i64(array: Option<&Int64Array>, row: usize) -> Option<i64> {
    array.filter(|values| !values.is_null(row)).map(|values| values.value(row))
}

fn optional_str(array: Option<&StringArray>, row: usize) -> Option<&str> {
    array.filter(|values| !values.is_null(row)).map(|values| values.value(row))
}
