use std::path::{Path, PathBuf};

use domain::KstDate;
use market_time::kst;

use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const TRADES_PER_DAY: usize = 40_000;
pub const BOOKS_PER_DAY: usize = 40_000;
pub const PROGRAM_ROWS_PER_DAY: usize = 10_000;
pub const BROKER_ROWS_PER_DAY: usize = 5_000;
pub const EXPECTED_ROWS_PER_DAY: usize = 2_000;
pub const AFTER_HOURS_ROWS: usize = 200;
pub const VI_PER_DAY: usize = 4;
pub const COLLECTED_STOCKS: usize = 1_900;
pub const PRICE_STEP_WON: usize = 100;
pub const BASE_PRICE_WON: usize = 70_000;
pub const WALL_QTY: usize = 60_000;
pub const DAY_OPEN_SEC: usize = 8 * 3600;
pub const DAY_SECONDS: usize = 12 * 3600;
pub const KEY_NAME: &str = "collect-01";
pub const REPLAY_DIR: &str = "replay";
pub const SHARED_DIR: &str = "shared";
const CLOCK_START: &str = "20261106201000";
const ROUTE_PREFIXES: [&str; 15] = [
    "/api/book-replay",
    "/api/symbols/{code}/book-replay",
    "/api/premarket",
    "/api/symbols/{code}/premarket",
    "/api/symbols/{code}/after-hours",
    "/api/symbols/{code}/brokers",
    "/api/symbols/{code}/expected-history",
    "/api/symbols/{code}/fresh-walls",
    "/api/symbols/{code}/micro-events",
    "/api/symbols/{code}/quote-",
    "/api/symbols/{code}/tick-cvd",
    "/api/symbols/{code}/volume-profile",
    "/api/symbols/{code}/tape-velocity",
    "/api/symbols/{code}/foreign-broker-series",
    "/api/watch/micro",
];
const LIVE_ROUTE_PREFIXES: [&str; 3] = ["/api/symbols/{code}/program-series", "/api/symbols/{code}/program-trades", "/api/symbols/{code}/trades/older"];

pub fn today() -> KstDate {
    market::last_day()
}

pub fn past_days(count: usize) -> Vec<KstDate> {
    market::weekdays_through(today().add_days(-1), count)
}

pub fn hoga_dir(seed: &Path) -> PathBuf {
    seed.join(REPLAY_DIR)
}

pub fn shared_dir(seed: &Path) -> PathBuf {
    hoga_dir(seed).join(SHARED_DIR)
}

pub fn now_ms() -> i64 {
    kst(today(), 20, 10, 0).unix() * 1000
}

pub fn midnight_ms(day: KstDate) -> i64 {
    kst(day, 0, 0, 0).unix() * 1000
}

pub fn price_at(second_of_day: usize) -> usize {
    BASE_PRICE_WON + PRICE_STEP_WON * ((second_of_day / 600) % 20) - PRICE_STEP_WON * 10
}

pub fn hhmmss(second_of_day: usize) -> String {
    format!("{:02}{:02}{:02}", second_of_day / 3600, second_of_day / 60 % 60, second_of_day % 60)
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if ROUTE_PREFIXES.iter().chain(&LIVE_ROUTE_PREFIXES).any(|prefix| read.route.starts_with(prefix)) {
        launch.overrides.push(("VALLY_HOGA_DATA_DIR", hoga_dir(seed).into_os_string()));
        launch.overrides.push(("VALLY_CLOCK_START", CLOCK_START.into()));
    }
}

pub fn build(_: &Path) {}
