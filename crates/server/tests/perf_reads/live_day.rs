use std::io::Write as _;
use std::path::Path;

use domain::MicroSide;
use domain::{FreshWall, FreshWallChange};
use serde_json::json;
use server::collected::kind::{AfterHoursBook, Brokers, CollectedKind, ExpectedTrades, FreshWallChanges, MicroEvents, ProgramFlow, TradeTicks, ViEvents};
use server::fresh_walls::change_to_flow_row;
use server::shared_data::{
    DataKind, FeedWriter, FlowDescription, FlowLinkEvent, FlowLinkLine, FlowRow, FlowWriter, Header, Ladder, LevelQty, LiveQuoteWriter, QuoteMinute, TradeMinuteLine, VenueQuote,
    flow_links_path, flow_path, trade_minute_path,
};

use crate::market;
use crate::replay_day::{self as replay, KEY_NAME, PRICE_STEP_WON, price_at};

pub const PREMARKET_STOCK_ROWS: usize = 120;
pub const WATCH_STOCKS: usize = 200;
pub const WATCH_TICKS: usize = 2_000;
pub const WATCH_PROGRAM_ROWS: usize = 500;
pub const MICRO_EVENT_ROWS: usize = 2_000;
pub const FRESH_WALL_ROWS: usize = 2_000;
pub const RAW_OTHER_STOCK_LINES: usize = 2_000;
const RAW_SLOT_SECONDS: usize = 300;
const BOOK_LEVELS: usize = 10;
const FLOW_BATCH_ROWS: usize = 5_000;
const QUOTE_FIRST_MINUTE: usize = 8 * 60;
const QUOTE_MINUTES: usize = 720;

pub fn quote_minute(offset: usize) -> QuoteMinute {
    let minute = QUOTE_FIRST_MINUTE + offset;
    let price = price_at(minute * 60) as i64;
    let step = PRICE_STEP_WON as i64;
    let ladder = Ladder {
        asks: (0..BOOK_LEVELS as i64).map(|level| LevelQty(price + step * (level + 1), 300 + (offset as i64 * (level + 3)) % 997)).collect(),
        bids: (0..BOOK_LEVELS as i64).map(|level| LevelQty(price - step * level, 300 + (offset as i64 * (level + 5)) % 991)).collect(),
    };
    let venue = VenueQuote { close: ladder.clone(), peak: ladder.clone(), price_max: ladder };
    QuoteMinute { minute: minute as u16, close_sec: (minute * 60 + 59) as u32, single_price: false, combined: venue.clone(), krx: venue.clone(), nxt: venue }
}

pub fn build(dir: &Path) {
    let hoga = replay::hoga_dir(dir);
    let shared = replay::shared_dir(dir);
    let code = market::CHART_CODE;
    write_busy_flows(&shared, code);
    write_market_premarket(&shared, code);
    write_watch_flows(&shared, code);
    write_links(&shared);
    write_quotes(&shared, code);
    write_trade_minutes(&shared, code);
    write_raw_wire(&hoga, code);
}

fn second_of(row: usize, rows: usize, start_sec: usize, length_sec: usize) -> usize {
    start_sec + row * length_sec / rows
}

fn flow(shared: &Path, type_code: &str, code: &str, fids: &[u32], rows: Vec<FlowRow>) {
    let date = replay::today().yyyymmdd();
    let path = flow_path(shared, &date, type_code, code, KEY_NAME);
    let mut writer = FlowWriter::open(&path, FlowDescription::new(type_code, code, &date, KEY_NAME, fids)).unwrap();
    for batch in rows.chunks(FLOW_BATCH_ROWS) {
        writer.append(batch).unwrap();
    }
}

fn timed_rows(rows: usize, start_sec: usize, length_sec: usize, fids: &[u32], value: impl Fn(u32, usize, usize) -> String) -> Vec<FlowRow> {
    let midnight = replay::midnight_ms(replay::today());
    (0..rows)
        .map(|row| {
            let second = second_of(row, rows, start_sec, length_sec);
            FlowRow { recv_ms: midnight + second as i64 * 1000 + (row % 1000) as i64, values: fids.iter().map(|&fid| Some(value(fid, row, second))).collect() }
        })
        .collect()
}

fn tick_qty(row: usize) -> i64 {
    match row {
        row if row.is_multiple_of(500) => 2_000,
        row if row.is_multiple_of(2) => 1 + (row % 400) as i64,
        row => -(1 + (row % 300) as i64),
    }
}

fn tick_value(fid: u32, row: usize, second: usize) -> String {
    let price = price_at(second);
    match fid {
        20 => replay::hhmmss(second),
        10 => format!("+{price}"),
        15 => format!("{:+}", tick_qty(row)),
        1313 => (price as i64 * tick_qty(row).abs() / 1_000_000).to_string(),
        _ => if row.is_multiple_of(5) { "NXT" } else { "KRX" }.to_owned(),
    }
}

fn program_value(fid: u32, row: usize, second: usize) -> String {
    match fid {
        20 => replay::hhmmss(second),
        10 => price_at(second).to_string(),
        202 | 210 => row.to_string(),
        204 | 212 => (row * 7 / 100).to_string(),
        206 => (row * 2).to_string(),
        208 => (row * 14 / 100).to_string(),
        _ => "+1".to_owned(),
    }
}

fn expected_value(fid: u32, row: usize, second: usize) -> String {
    match fid {
        20 => replay::hhmmss(second),
        10 => (price_at(second) + row % 7 * PRICE_STEP_WON).to_string(),
        11 => "+500".to_owned(),
        12 => "+0.71".to_owned(),
        15 => (100 + row % 900).to_string(),
        13 => (1_000 + row * 13).to_string(),
        _ => "2".to_owned(),
    }
}

fn broker_value(fid: u32, row: usize, _: usize) -> String {
    const NAMES: [&str; 5] = ["모간서울", "골드만삭스", "미래에셋", "키움증권", "한국증권"];
    let rank = (fid % 5) as usize;
    match fid {
        141..=145 | 151..=155 => NAMES[(fid as usize - 141) % 5].to_owned(),
        146..=150 | 156..=160 => format!("{:03}", fid - 145),
        267 => (row % 5000).to_string(),
        268 => "10".to_owned(),
        _ => (row * (rank + 2) + 100).to_string(),
    }
}

fn write_busy_flows(shared: &Path, code: &str) {
    flow(shared, TradeTicks::TYPE_CODE, code, TradeTicks::fids(), timed_rows(replay::TRADES_PER_DAY, replay::DAY_OPEN_SEC, replay::DAY_SECONDS, TradeTicks::fids(), tick_value));
    flow(shared, ProgramFlow::TYPE_CODE, code, ProgramFlow::fids(), timed_rows(replay::PROGRAM_ROWS_PER_DAY, 9 * 3600, 23_400, ProgramFlow::fids(), program_value));
    flow(shared, Brokers::TYPE_CODE, code, Brokers::fids(), timed_rows(replay::BROKER_ROWS_PER_DAY, 9 * 3600, 23_400, Brokers::fids(), broker_value));
    flow(shared, ExpectedTrades::TYPE_CODE, code, ExpectedTrades::fids(), timed_rows(replay::EXPECTED_ROWS_PER_DAY, 8 * 3600 + 1800, 1800, ExpectedTrades::fids(), expected_value));
    flow(shared, AfterHoursBook::TYPE_CODE, code, AfterHoursBook::fids(), timed_rows(replay::AFTER_HOURS_ROWS, 15 * 3600 + 1800, 1800, AfterHoursBook::fids(), |fid, row, second| match fid {
        21 => replay::hhmmss(second),
        131 => (10_000 + row).to_string(),
        _ => (20_000 + row).to_string(),
    }));
    flow(shared, ViEvents::TYPE_CODE, code, ViEvents::fids(), timed_rows(replay::VI_PER_DAY, 10 * 3600, 4 * 3600, ViEvents::fids(), |fid, _, second| match fid {
        9001 => market::CHART_CODE.to_owned(),
        9068 | 9069 => "1".to_owned(),
        1223 => replay::hhmmss(second),
        1224 => replay::hhmmss(second + 120),
        1225 => "2".to_owned(),
        1238 | 1239 | 1489 => "2.86".to_owned(),
        1490 => "2".to_owned(),
        _ => "70500".to_owned(),
    }));
    flow(shared, MicroEvents::TYPE_CODE, code, MicroEvents::fids(), timed_rows(MICRO_EVENT_ROWS, 9 * 3600, 23_400, MicroEvents::fids(), |fid, row, second| match fid {
        1 => if row.is_multiple_of(2) { "S" } else { "I" }.to_owned(),
        2 => if row.is_multiple_of(3) { "A" } else { "B" }.to_owned(),
        3 => price_at(second).to_string(),
        4 => (5_000 + row % 1000).to_string(),
        5 => (20_000 + row % 1000).to_string(),
        6 => "4000".to_owned(),
        _ => "100".to_owned(),
    }));
    let midnight = replay::midnight_ms(replay::today());
    let walls = (0..FRESH_WALL_ROWS)
        .map(|row| {
            let second = second_of(row / 2, FRESH_WALL_ROWS / 2, 9 * 3600, 23_400);
            let born_ms = midnight + second as i64 * 1000;
            let price = (price_at(second) + 5 * PRICE_STEP_WON) as u64;
            let wall = FreshWall { id: (row / 2) as u32, side: MicroSide::Ask, low_won: price, high_won: price, born_ms, added_from_ms: born_ms - 1_000, added_to_ms: born_ms, qty: 60_000, peak_qty: 60_000, level_median_qty: 800 };
            if row.is_multiple_of(2) { change_to_flow_row(born_ms, FreshWallChange::Appeared(wall)) } else { change_to_flow_row(born_ms + 10_000, FreshWallChange::Ended { wall, ended_ms: born_ms + 10_000 }) }
        })
        .collect();
    flow(shared, FreshWallChanges::TYPE_CODE, code, FreshWallChanges::fids(), walls);
}

fn write_market_premarket(shared: &Path, busy: &str) {
    for code in market::codes().iter().take(replay::COLLECTED_STOCKS).filter(|code| code.as_str() != busy) {
        flow(shared, ExpectedTrades::TYPE_CODE, code, ExpectedTrades::fids(), timed_rows(PREMARKET_STOCK_ROWS, 8 * 3600 + 1800, 1800, ExpectedTrades::fids(), expected_value));
    }
}

fn write_watch_flows(shared: &Path, busy: &str) {
    for code in market::codes().iter().take(WATCH_STOCKS).filter(|code| code.as_str() != busy) {
        flow(shared, TradeTicks::TYPE_CODE, code, TradeTicks::fids(), timed_rows(WATCH_TICKS, replay::DAY_OPEN_SEC, replay::DAY_SECONDS, TradeTicks::fids(), tick_value));
        flow(shared, ProgramFlow::TYPE_CODE, code, ProgramFlow::fids(), timed_rows(WATCH_PROGRAM_ROWS, 9 * 3600, 23_400, ProgramFlow::fids(), program_value));
    }
}

fn write_links(shared: &Path) {
    let path = flow_links_path(shared, &replay::today().yyyymmdd(), KEY_NAME);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let opened = replay::midnight_ms(replay::today()) + replay::DAY_OPEN_SEC as i64 * 1000;
    let lines: String = [(opened, FlowLinkEvent::Start), (opened, FlowLinkEvent::Live), (replay::now_ms(), FlowLinkEvent::Alive)]
        .into_iter()
        .map(|(t, event)| format!("{}\n", serde_json::to_string(&FlowLinkLine { t, event }).unwrap()))
        .collect();
    std::fs::write(path, lines).unwrap();
}

fn write_quotes(shared: &Path, code: &str) {
    let mut writer = LiveQuoteWriter::open(shared, &replay::today().yyyymmdd(), KEY_NAME, replay::now_ms() / 1000).unwrap();
    for offset in 0..QUOTE_MINUTES {
        writer.append_minute(code, &quote_minute(offset)).unwrap();
    }
    writer.sync().unwrap();
}

fn write_trade_minutes(shared: &Path, code: &str) {
    let today = replay::today();
    let path = trade_minute_path(shared, &today.yyyymmdd(), KEY_NAME, code);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut writer = FeedWriter::open_at(&path, Header::new(DataKind::TradeMinute, today, 1, 1, Vec::new())).unwrap();
    let per_minute = replay::TRADES_PER_DAY / QUOTE_MINUTES;
    for offset in 0..QUOTE_MINUTES {
        let minute = QUOTE_FIRST_MINUTE + offset;
        let trades = (0..per_minute).map(|trade| {
            let second = minute * 60 + trade * 60 / per_minute;
            (second as u32, price_at(second) as u64, tick_qty(offset * per_minute + trade))
        });
        writer.append(&TradeMinuteLine { minute: minute as u16, trades: trades.collect() }).unwrap();
    }
}

fn write_raw_wire(hoga: &Path, code: &str) {
    let today = replay::today();
    let date = today.yyyymmdd();
    std::fs::create_dir_all(hoga.join("plan")).unwrap();
    let plan = json!({"format_version": 1, "keys": [{"name": KEY_NAME, "stocks": [code]}]});
    std::fs::write(hoga.join("plan").join(format!("{date}.json")), plan.to_string()).unwrap();
    let folder = hoga.join("raw").join(&date).join(KEY_NAME);
    std::fs::create_dir_all(&folder).unwrap();
    let midnight = replay::midnight_ms(today);
    let slots = replay::DAY_SECONDS / RAW_SLOT_SECONDS;
    let books = replay::BOOKS_PER_DAY / slots;
    let programs = replay::PROGRAM_ROWS_PER_DAY / slots;
    for slot in 0..slots {
        let start = replay::DAY_OPEN_SEC + slot * RAW_SLOT_SECONDS;
        let path = folder.join(format!("{:02}{:02}-000.jsonl.zst", start / 3600, start / 60 % 60));
        let mut out = zstd::stream::write::Encoder::new(std::fs::File::create(path).unwrap(), 1).unwrap();
        let mut line = |second: usize, row: usize, kind: &str, item: &str, values: serde_json::Value| {
            let recv_ms = midnight + second as i64 * 1000 + (row % 1000) as i64;
            writeln!(out, "{}", json!({"recv_ms": recv_ms, "msg": {"trnm": "REAL", "data": [{"type": kind, "item": item, "values": values}]}})).unwrap();
        };
        let item = format!("{code}_AL");
        for row in 0..books {
            let second = second_of(row, books, start, RAW_SLOT_SECONDS);
            let price = price_at(second);
            let mut values = serde_json::Map::new();
            values.insert("21".into(), replay::hhmmss(second).into());
            for level in 0..BOOK_LEVELS {
                values.insert((41 + level).to_string(), format!("+{}", price + PRICE_STEP_WON * (level + 1)).into());
                values.insert((51 + level).to_string(), format!("+{}", price - PRICE_STEP_WON * level).into());
                values.insert((61 + level).to_string(), (300 + row % 97).to_string().into());
                values.insert((71 + level).to_string(), (300 + row % 89).to_string().into());
            }
            values.insert("121".into(), "5000".into());
            values.insert("125".into(), "6000".into());
            line(second, row, "0D", &item, values.into());
            line(second, row, "0B", &item, json!({"20": replay::hhmmss(second), "10": format!("+{price}"), "15": format!("{:+}", tick_qty(row)), "9081": "KRX"}));
        }
        for row in 0..programs {
            let second = second_of(row, programs, start, RAW_SLOT_SECONDS);
            line(second, row, "0w", &item, json!({"20": replay::hhmmss(second), "202": row.to_string(), "204": "7", "206": (row * 2).to_string(), "208": "14"}));
        }
        for row in 0..RAW_OTHER_STOCK_LINES {
            line(second_of(row, RAW_OTHER_STOCK_LINES, start, RAW_SLOT_SECONDS), row, "0B", "000660_AL", json!({"20": "090000", "10": "+180000", "15": "+10", "9081": "KRX"}));
        }
        out.finish().unwrap();
    }
}
