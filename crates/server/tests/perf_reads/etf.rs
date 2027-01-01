use std::path::Path;

use domain::KstDate;
use serde_json::{Value, json};

use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const FUNDS: usize = 1_000;
pub const HOLDINGS_PER_FUND: usize = 100;
pub const HELD_STOCKS: usize = 600;
pub const PDF_DAYS: usize = 61;
pub const SHARES_DAYS: usize = 250;
const PDF_DIR: &str = "etf-pdf";
const SHARES_DIR: &str = "etf-shares";
const ROUTE_PREFIX: &str = "/api/etf";
const INDEX_FUNDS: [(&str, &str); 8] = [
    ("069500", "KODEX 200"),
    ("229200", "KODEX 코스닥150"),
    ("122630", "KODEX 레버리지"),
    ("252670", "KODEX 200선물인버스2X"),
    ("233740", "TIGER 코스닥150 레버리지"),
    ("494220", "KODEX 삼성전자선물단일종목레버리지"),
    ("494230", "KODEX SK하이닉스선물단일종목레버리지"),
    ("494240", "KODEX 삼성전자선물단일종목인버스2X"),
];

struct Etf {
    code: String,
    name: String,
}

pub fn build(dir: &Path) {
    let funds = funds();
    write_holdings(&dir.join(PDF_DIR), &funds);
    write_shares(&dir.join(SHARES_DIR), &funds);
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if read.route.starts_with(ROUTE_PREFIX) {
        launch.overrides.push(("VALLY_ETF_PDF_DIR", seed.join(PDF_DIR).into_os_string()));
        launch.overrides.push(("VALLY_ETF_SHARES_DIR", seed.join(SHARES_DIR).into_os_string()));
        let listed: Vec<(String, String)> = funds().into_iter().map(|fund| (fund.code, fund.name)).collect();
        launch.transport.set_krx_market(market::listing_etfs(&listed));
    }
}

fn funds() -> Vec<Etf> {
    let catalog: Value = serde_json::from_str(include_str!("../../data/etf/funds.json")).unwrap();
    let mut funds: Vec<Etf> = catalog["funds"].as_array().unwrap().iter().map(|fund| Etf { code: fund["code"].as_str().unwrap().into(), name: fund["name"].as_str().unwrap().into() }).collect();
    for (code, name) in INDEX_FUNDS {
        if funds.iter().all(|fund| fund.code != code) {
            funds.push(Etf { code: code.into(), name: name.into() });
        }
    }
    let synthetic = FUNDS - funds.len();
    funds.extend((0..synthetic).map(|index| Etf { code: format!("{}", 600_000 + index * 10), name: format!("가상 ETF {index}") }));
    funds
}

fn holdings_of(fund: usize, day: usize, codes: &[String]) -> Vec<Value> {
    (0..HOLDINGS_PER_FUND)
        .map(|slot| {
            let turnover = usize::from(slot == HOLDINGS_PER_FUND - 1) * (day / 5);
            let stock = if slot == 0 { 0 } else { 1 + (fund * 7 + slot + turnover) % (HELD_STOCKS - 1) };
            let quantity = 1_000 + slot * 3 + if (slot + day + fund).is_multiple_of(9) { day * 5 } else { 0 };
            json!({"code": codes[stock], "name": market::name_of(stock), "cuQuantity": quantity, "weightBps": 90 + (slot + day) % 20})
        })
        .collect()
}

fn write_holdings(dir: &Path, funds: &[Etf]) {
    let codes = market::codes();
    for (day, date) in market::weekdays_through(market::last_day(), PDF_DAYS).into_iter().enumerate() {
        let folder = dir.join("pdf").join(date.yyyymmdd());
        std::fs::create_dir_all(&folder).unwrap();
        for (index, fund) in funds.iter().enumerate() {
            let stored = json!({"schemaVersion": 1, "code": fund.code, "asOf": date.to_string(), "holdings": holdings_of(index, day, &codes)});
            std::fs::write(folder.join(format!("{}.json", fund.code)), stored.to_string()).unwrap();
        }
    }
}

fn shares_row(index: usize, fund: &Etf, day: usize) -> Value {
    let listed = 1_000_000 + (index as u64 * 7_919) % 9_000_000 + (day as u64 * (index as u64 % 11)) * 1_000;
    let close = 10_000 + (index as u64 * 131) % 40_000 + (day as u64 * 37) % 500;
    let worth = listed * close;
    json!({"code": fund.code, "name": fund.name, "listedShares": listed, "aumWon": worth, "marketCapWon": worth, "nav": close as f64 * (1.0 + (index % 7) as f64 / 10_000.0), "closePrice": close, "tradingValueWon": worth / 20})
}

fn write_shares(dir: &Path, funds: &[Etf]) {
    let folder = dir.join("days");
    std::fs::create_dir_all(&folder).unwrap();
    let days: Vec<KstDate> = market::weekdays_through(market::last_day(), SHARES_DAYS);
    for (day, date) in days.into_iter().enumerate() {
        let rows: Vec<Value> = funds.iter().enumerate().map(|(index, fund)| shares_row(index, fund, day)).collect();
        std::fs::write(folder.join(format!("{}.json", date.yyyymmdd())), json!({"schemaVersion": 1, "date": date.to_string(), "rows": rows}).to_string()).unwrap();
    }
}
