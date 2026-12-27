use std::path::Path;

use duckdb::Connection;
use server::shared_data::micro_minutes::{self, DEFAULT_BUCKETS, FORMAT_VERSION, METADATA_BUCKETS, METADATA_FORMAT_VERSION};

use crate::market;
use crate::replay_day as replay;

pub const SUMMARY_DAYS: usize = 19;
pub const SUMMARY_MINUTES: usize = 390;
const FIRST_MINUTE: usize = 9 * 60;

pub fn build(dir: &Path) {
    let shared = replay::shared_dir(dir);
    let connection = Connection::open_in_memory().unwrap();
    connection.execute_batch("CREATE TEMP TABLE stocks (symbol VARCHAR, bucket INTEGER)").unwrap();
    let mut appender = connection.appender("stocks").unwrap();
    for code in market::codes().into_iter().take(replay::COLLECTED_STOCKS) {
        let bucket = micro_minutes::bucket_of(&code, DEFAULT_BUCKETS) as i64;
        appender.append_row(duckdb::params![code, bucket]).unwrap();
    }
    appender.flush().unwrap();
    drop(appender);
    let days = replay::past_days(SUMMARY_DAYS);
    let template = micro_minutes::day_dir(&shared, &days[0].yyyymmdd());
    std::fs::create_dir_all(&template).unwrap();
    for bucket in 0..DEFAULT_BUCKETS {
        let path = micro_minutes::bucket_path(&shared, &days[0].yyyymmdd(), bucket);
        connection
            .execute_batch(&format!(
                "COPY (SELECT symbol, ({FIRST_MINUTE} + m.i)::INTEGER AS minute, 40::BIGINT AS trades, (500 + m.i)::BIGINT AS buy_volume, 400::BIGINT AS sell_volume, 63000000::BIGINT AS total_traded_won,
                 (m.i % 7 - 3)::BIGINT * 100000000 AS whale_net_won, 30000000::BIGINT AS large_net_won, 5000000::BIGINT AS mid_net_won, 100000::BIGINT AS retail_net_won,
                 m.i::BIGINT AS program_net_buy_qty, (m.i * 7)::BIGINT AS program_net_buy_million_won, (m.i * 14)::BIGINT AS program_buy_million_won, (m.i * 7)::BIGINT AS program_sell_million_won,
                 m.i::BIGINT AS foreign_est_net_qty, m.i::BIGINT AS top5_foreign_net_qty
                 FROM stocks, range({SUMMARY_MINUTES}) m(i) WHERE bucket = {bucket} ORDER BY symbol, minute)
                 TO '{}' (FORMAT parquet, COMPRESSION zstd, KV_METADATA {{ '{METADATA_FORMAT_VERSION}': '{FORMAT_VERSION}', '{METADATA_BUCKETS}': '{DEFAULT_BUCKETS}' }})",
                path.display()
            ))
            .unwrap();
    }
    for day in &days[1..] {
        let folder = micro_minutes::day_dir(&shared, &day.yyyymmdd());
        std::fs::create_dir_all(&folder).unwrap();
        for entry in std::fs::read_dir(&template).unwrap() {
            let entry = entry.unwrap();
            std::fs::hard_link(entry.path(), folder.join(entry.file_name())).unwrap();
        }
    }
}
