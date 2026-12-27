use std::path::Path;

use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const HISTORY_DAYS: usize = 750;
const ROUTE_PREFIXES: [&str; 2] = ["/api/symbols/{code}/foreign-holdings", "/api/symbols/{code}/investor-"];

pub fn build(_: &Path) {}

pub fn arm(_: &Path, read: &Read, launch: &mut Launch) {
    if ROUTE_PREFIXES.iter().any(|prefix| read.route.starts_with(prefix)) {
        launch.transport.set_krx_market(market::market_with_history(market::CHART_CODE, HISTORY_DAYS));
    }
}
