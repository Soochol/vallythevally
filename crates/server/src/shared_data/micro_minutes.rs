use std::path::{Path, PathBuf};

pub const MICRO_MINUTES_FOLDER: &str = "micro-minutes";
pub const FORMAT_VERSION: u32 = 1;
pub const DEFAULT_BUCKETS: usize = 64;

pub const METADATA_FORMAT_VERSION: &str = "vally.format_version";
pub const METADATA_BUCKET: &str = "vally.bucket";
pub const METADATA_BUCKETS: &str = "vally.buckets";

pub const COL_SYMBOL: &str = "symbol";
pub const COL_MINUTE: &str = "minute";
pub const COL_TRADES: &str = "trades";
pub const COL_BUY_VOLUME: &str = "buy_volume";
pub const COL_SELL_VOLUME: &str = "sell_volume";
pub const COL_TOTAL_TRADED_WON: &str = "total_traded_won";
pub const COL_WHALE_NET_WON: &str = "whale_net_won";
pub const COL_LARGE_NET_WON: &str = "large_net_won";
pub const COL_MID_NET_WON: &str = "mid_net_won";
pub const COL_RETAIL_NET_WON: &str = "retail_net_won";
pub const COL_PROGRAM_NET_BUY_QTY: &str = "program_net_buy_qty";
pub const COL_PROGRAM_NET_BUY_MILLION_WON: &str = "program_net_buy_million_won";
pub const COL_PROGRAM_BUY_MILLION_WON: &str = "program_buy_million_won";
pub const COL_PROGRAM_SELL_MILLION_WON: &str = "program_sell_million_won";
pub const COL_FOREIGN_EST_NET_QTY: &str = "foreign_est_net_qty";
pub const COL_TOP5_FOREIGN_NET_QTY: &str = "top5_foreign_net_qty";

pub const DELTA_ENCODED_COLUMNS: [&str; 15] = [
    COL_MINUTE,
    COL_TRADES,
    COL_BUY_VOLUME,
    COL_SELL_VOLUME,
    COL_TOTAL_TRADED_WON,
    COL_WHALE_NET_WON,
    COL_LARGE_NET_WON,
    COL_MID_NET_WON,
    COL_RETAIL_NET_WON,
    COL_PROGRAM_NET_BUY_QTY,
    COL_PROGRAM_NET_BUY_MILLION_WON,
    COL_PROGRAM_BUY_MILLION_WON,
    COL_PROGRAM_SELL_MILLION_WON,
    COL_FOREIGN_EST_NET_QTY,
    COL_TOP5_FOREIGN_NET_QTY,
];

pub const ALL_COLUMNS: [&str; 16] = [
    COL_SYMBOL,
    COL_MINUTE,
    COL_TRADES,
    COL_BUY_VOLUME,
    COL_SELL_VOLUME,
    COL_TOTAL_TRADED_WON,
    COL_WHALE_NET_WON,
    COL_LARGE_NET_WON,
    COL_MID_NET_WON,
    COL_RETAIL_NET_WON,
    COL_PROGRAM_NET_BUY_QTY,
    COL_PROGRAM_NET_BUY_MILLION_WON,
    COL_PROGRAM_BUY_MILLION_WON,
    COL_PROGRAM_SELL_MILLION_WON,
    COL_FOREIGN_EST_NET_QTY,
    COL_TOP5_FOREIGN_NET_QTY,
];

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

pub fn bucket_of(symbol: &str, buckets: usize) -> usize {
    assert!(buckets > 0, "버킷 수는 1 이상이어야 합니다");
    let mut hash = FNV_OFFSET_BASIS;
    for byte in symbol.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    (hash % buckets as u64) as usize
}

pub fn bucket_file_name(bucket: usize) -> String {
    format!("{bucket:03}.parquet")
}

pub fn root_dir(shared_dir: &Path) -> PathBuf {
    shared_dir.join(MICRO_MINUTES_FOLDER)
}

pub fn day_dir(shared_dir: &Path, date: &str) -> PathBuf {
    root_dir(shared_dir).join(date)
}

pub fn bucket_path(shared_dir: &Path, date: &str, bucket: usize) -> PathBuf {
    day_dir(shared_dir, date).join(bucket_file_name(bucket))
}

pub fn symbol_bucket_path(shared_dir: &Path, date: &str, symbol: &str, buckets: usize) -> PathBuf {
    bucket_path(shared_dir, date, bucket_of(symbol, buckets))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    #[test]
    fn fnv1a_bucket_matches_collected_store_rule() {
        assert_eq!(bucket_of("005930_AL", DEFAULT_BUCKETS), 56);
        let code_bucket = bucket_of("005930", DEFAULT_BUCKETS);
        assert!(code_bucket < DEFAULT_BUCKETS);
        assert_eq!(code_bucket, bucket_of("005930", DEFAULT_BUCKETS));
    }

    #[test]
    fn paths_follow_micro_minutes_layout() {
        let shared = Path::new("/srv/shared");
        assert_eq!(root_dir(shared), PathBuf::from("/srv/shared/micro-minutes"));
        assert_eq!(day_dir(shared, "20261204"), PathBuf::from("/srv/shared/micro-minutes/20261204"));
        assert_eq!(bucket_path(shared, "20261204", 7), PathBuf::from("/srv/shared/micro-minutes/20261204/007.parquet"));
        let expected_bucket = bucket_of("005930", DEFAULT_BUCKETS);
        assert_eq!(
            symbol_bucket_path(shared, "20261204", "005930", DEFAULT_BUCKETS),
            PathBuf::from(format!("/srv/shared/micro-minutes/20261204/{expected_bucket:03}.parquet"))
        );
    }

    #[test]
    fn delta_columns_cover_all_integer_columns_without_duplicates() {
        let unique: BTreeSet<&str> = DELTA_ENCODED_COLUMNS.into_iter().collect();
        assert_eq!(unique.len(), DELTA_ENCODED_COLUMNS.len());
        assert!(!unique.contains(COL_SYMBOL));
        assert_eq!(ALL_COLUMNS.len(), DELTA_ENCODED_COLUMNS.len() + 1);
        for column in &ALL_COLUMNS[1..] {
            assert!(unique.contains(column), "missing delta column: {column}");
        }
    }
}
