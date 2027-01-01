use std::path::Path;

use domain::{KstDate, Weekday};
use duckdb::Connection;
use duckdb::types::Value as DuckValue;

use crate::common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use crate::common::support::{summary, template_db};
use crate::scene::Launch;
use crate::table::Read;

pub const STOCKS: usize = 4_330;
pub const KOSPI_STOCKS: usize = 950;
pub const DAILY_BAR_DAYS: usize = 2_500;
pub const CHART_CODE: &str = "005930";
const LAST_DAY: (i32, u8, u8) = (2026, 11, 6);
const HEAD_CODES: [(&str, &str); 2] = [(CHART_CODE, "삼성전자"), ("000660", "SK하이닉스")];
const SCREENER_FILE: &str = "screener.duckdb";
const TRANSPORT_BARS: usize = 2;
const ETF_MARKET_CODE: &str = "8";

pub fn last_day() -> KstDate {
    KstDate::new(LAST_DAY.0, LAST_DAY.1, LAST_DAY.2).unwrap()
}

pub fn weekdays_through(last: KstDate, count: usize) -> Vec<KstDate> {
    let mut days: Vec<KstDate> = std::iter::successors(Some(last), |day| Some(day.add_days(-1)))
        .filter(|day| !matches!(day.weekday(), Weekday::Sat | Weekday::Sun))
        .take(count)
        .collect();
    days.reverse();
    days
}

pub fn codes() -> Vec<String> {
    (0..STOCKS).map(code_of).collect()
}

fn code_of(index: usize) -> String {
    HEAD_CODES.get(index).map_or_else(|| format!("{:06}", 100_000 + index * 10), |(code, _)| (*code).to_owned())
}

pub fn name_of(index: usize) -> String {
    HEAD_CODES.get(index).map_or_else(|| format!("가상{index:04}"), |(_, name)| (*name).to_owned())
}

fn scramble(stock: usize, day: usize) -> u64 {
    let mixed = (stock as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (day as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F);
    mixed ^ (mixed >> 31)
}

fn close_of(stock: usize, day: usize) -> u64 {
    let level = 5_000 + (stock as u64 * 7_919) % 195_000;
    let cycle = 40 + (stock % 7) as u64 * 30;
    let phase = (day as u64 + stock as u64 * 13) % cycle;
    let wave = phase.min(cycle - phase) * 400 / cycle;
    let noise = scramble(stock, day) % 41;
    level * (880 + wave + noise) / 1_000
}

pub fn bar_of(stock: usize, day: usize, date: KstDate) -> KrxBar {
    let close = close_of(stock, day);
    let open = if day == 0 { close } else { close_of(stock, day - 1) };
    let wick = close / 200;
    let volume = 10_000 + scramble(stock, day) % 990_000;
    KrxBar { day: date, open, high: open.max(close) + wick, low: open.min(close) - wick, close, volume, traded_million_won: volume * close / 1_000_000, base: open, adjustment_rate: None }
}

fn market_with(bars_per_stock: usize) -> KrxMarket {
    let days = weekdays_through(last_day(), DAILY_BAR_DAYS);
    let stocks = (0..STOCKS)
        .map(|index| KrxStock {
            code: code_of(index),
            name: name_of(index),
            market_code: if index < KOSPI_STOCKS { "0".into() } else { "10".into() },
            company_class_name: String::new(),
            reg_day: days[0],
            audit_info: "정상".into(),
            listed_shares: Some(1_000_000 + (index as u64 * 104_729) % 500_000_000),
            quoted: true,
            daily: DailyAnswer::Bars,
            bars: (DAILY_BAR_DAYS - bars_per_stock..DAILY_BAR_DAYS).map(|day| bar_of(index, day, days[day])).collect(),
        })
        .collect();
    KrxMarket { days, stocks }
}

pub fn listing_etfs(etfs: &[(String, String)]) -> KrxMarket {
    let mut market = market_with(TRANSPORT_BARS);
    let days = market.days.clone();
    market.stocks.retain(|stock| etfs.iter().all(|(code, _)| *code != stock.code));
    market.stocks.extend(etfs.iter().enumerate().map(|(index, (code, name))| KrxStock {
        code: code.clone(),
        name: name.clone(),
        market_code: ETF_MARKET_CODE.into(),
        company_class_name: String::new(),
        reg_day: days[0],
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars: (DAILY_BAR_DAYS - TRANSPORT_BARS..DAILY_BAR_DAYS).map(|day| bar_of(STOCKS + index, day, days[day])).collect(),
    }));
    market
}

pub fn market_with_history(code: &str, bars_per_stock: usize) -> KrxMarket {
    let mut market = market_with(TRANSPORT_BARS);
    let days = market.days.clone();
    for (index, stock) in market.stocks.iter_mut().enumerate().filter(|(_, stock)| stock.code == code) {
        stock.bars = (DAILY_BAR_DAYS - bars_per_stock..DAILY_BAR_DAYS).map(|day| bar_of(index, day, days[day])).collect();
    }
    market
}

pub fn build(dir: &Path) {
    let path = dir.join(SCREENER_FILE);
    let market = market_with(0);
    template_db::seed_market_store(&path, &market);
    append_daily_bars(&path, &market.days);
}

fn append_daily_bars(path: &Path, days: &[KstDate]) {
    let connection = Connection::open(path).unwrap();
    let mut appender = connection.appender("daily").unwrap();
    for stock in 0..STOCKS {
        let code = code_of(stock);
        for (day, &date) in days.iter().enumerate() {
            let bar = bar_of(stock, day, date);
            let date = DuckValue::Date32(i32::try_from(date.days_since_epoch()).unwrap());
            appender.append_row(duckdb::params![code, date, bar.open * 100, bar.high * 100, bar.low * 100, bar.close * 100, bar.volume, bar.traded_million_won]).unwrap();
        }
    }
    appender.flush().unwrap();
}

pub fn arm(seed: &Path, _read: &Read, launch: &mut Launch) {
    std::fs::copy(seed.join(SCREENER_FILE), launch.run_dir.join(SCREENER_FILE)).unwrap();
    let market = market_with(TRANSPORT_BARS);
    let rows = market
        .stocks
        .iter()
        .flat_map(|stock| ["", "_AL", "_NX"].map(|venue| summary::row(&format!("{}{venue}", stock.code), *stock.bars.last().unwrap(), "153000")))
        .collect();
    launch.transport.set_quote_rows(rows);
    launch.transport.set_krx_market(market);
}
