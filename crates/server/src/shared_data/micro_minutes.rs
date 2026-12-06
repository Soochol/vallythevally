use std::io;
use std::path::{Path, PathBuf};

use domain::{KstDate, KstTime, Period, TimeOfDay};

use crate::market_source::stream::TradeSide;
use crate::micro_series::{BrokerMinuteBucket, ProgramMinuteBucket, TickMinuteBucket, TickTier, classify_tick_tier};

pub const MICRO_MINUTES_FOLDER: &str = "micro-minutes";
pub const FORMAT_VERSION: u32 = 1;
pub const DEFAULT_BUCKETS: usize = 64;
pub const MINUTES_PER_DAY: usize = 1440;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColumnType {
    Utf8,
    Int32,
    Int64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ColumnSpec {
    pub name: &'static str,
    pub data_type: ColumnType,
    pub nullable: bool,
    pub delta_encoded: bool,
}

pub const SCHEMA_COLUMNS: [ColumnSpec; 16] = [
    ColumnSpec { name: COL_SYMBOL, data_type: ColumnType::Utf8, nullable: false, delta_encoded: false },
    ColumnSpec { name: COL_MINUTE, data_type: ColumnType::Int32, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_TRADES, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_BUY_VOLUME, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_SELL_VOLUME, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_TOTAL_TRADED_WON, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_WHALE_NET_WON, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_LARGE_NET_WON, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_MID_NET_WON, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_RETAIL_NET_WON, data_type: ColumnType::Int64, nullable: false, delta_encoded: true },
    ColumnSpec { name: COL_PROGRAM_NET_BUY_QTY, data_type: ColumnType::Int64, nullable: true, delta_encoded: true },
    ColumnSpec { name: COL_PROGRAM_NET_BUY_MILLION_WON, data_type: ColumnType::Int64, nullable: true, delta_encoded: true },
    ColumnSpec { name: COL_PROGRAM_BUY_MILLION_WON, data_type: ColumnType::Int64, nullable: true, delta_encoded: true },
    ColumnSpec { name: COL_PROGRAM_SELL_MILLION_WON, data_type: ColumnType::Int64, nullable: true, delta_encoded: true },
    ColumnSpec { name: COL_FOREIGN_EST_NET_QTY, data_type: ColumnType::Int64, nullable: true, delta_encoded: true },
    ColumnSpec { name: COL_TOP5_FOREIGN_NET_QTY, data_type: ColumnType::Int64, nullable: true, delta_encoded: true },
];

pub fn is_delta_encoded(column_name: &str) -> bool {
    SCHEMA_COLUMNS.iter().any(|col| col.name == column_name && col.delta_encoded)
}

const DAY_MILLIS: i64 = 86_400_000;

pub fn bucket_of(symbol: &str, buckets: usize) -> usize {
    super::fnv1a_bucket(symbol, buckets)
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

pub fn parse_hhmmss(raw: &str) -> Option<TimeOfDay> {
    let text = raw.trim();
    if text.len() != 6 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    TimeOfDay::hms(text[0..2].parse().ok()?, text[2..4].parse().ok()?, text[4..6].parse().ok()?)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TickMinuteSummary {
    pub trades: i64,
    pub buy_volume: i64,
    pub sell_volume: i64,
    pub total_traded_won: i64,
    pub whale_net_won: i64,
    pub large_net_won: i64,
    pub mid_net_won: i64,
    pub retail_net_won: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgramMinuteSummary {
    pub net_buy_qty: i64,
    pub net_buy_million_won: i64,
    pub buy_million_won: i64,
    pub sell_million_won: i64,
}

impl ProgramMinuteSummary {
    pub fn from_raw(net_buy_qty: i64, net_buy_million_won: i64, buy_million_won: u64, sell_million_won: u64) -> Self {
        Self {
            net_buy_qty,
            net_buy_million_won,
            buy_million_won: clamp_u64_to_i64(buy_million_won),
            sell_million_won: clamp_u64_to_i64(sell_million_won),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BrokerMinuteSummary {
    pub foreign_est_net_qty: Option<i64>,
    pub top5_foreign_net_qty: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicroMinuteRow {
    pub symbol: String,
    pub minute: i32,
    pub tick: TickMinuteSummary,
    pub program: Option<ProgramMinuteSummary>,
    pub broker: Option<BrokerMinuteSummary>,
}

impl MicroMinuteRow {
    pub fn minute_unix(&self, day_start_sec: i64) -> i64 {
        day_start_sec + i64::from(self.minute) * 60
    }

    pub fn tick_bucket(&self, day_start_sec: i64) -> Option<TickMinuteBucket> {
        (self.tick.trades > 0).then(|| TickMinuteBucket {
            minute_unix: self.minute_unix(day_start_sec),
            whale_won: i128::from(self.tick.whale_net_won),
            large_won: i128::from(self.tick.large_net_won),
            mid_won: i128::from(self.tick.mid_net_won),
            retail_won: i128::from(self.tick.retail_net_won),
            total_traded_won: self.tick.total_traded_won.max(0) as u128,
            tick_count: self.tick.trades.max(0) as u64,
            buy_vol: self.tick.buy_volume.max(0) as u64,
            sell_vol: self.tick.sell_volume.max(0) as u64,
        })
    }

    pub fn program_bucket(&self, day_start_sec: i64) -> Option<ProgramMinuteBucket> {
        self.program.map(|program| ProgramMinuteBucket {
            minute_unix: self.minute_unix(day_start_sec),
            net_buy_amount_million_won: program.net_buy_million_won,
            net_buy_qty: program.net_buy_qty,
            buy_amount_million_won: program.buy_million_won.max(0) as u64,
            sell_amount_million_won: program.sell_million_won.max(0) as u64,
        })
    }

    pub fn broker_bucket(&self, day_start_sec: i64) -> Option<BrokerMinuteBucket> {
        self.broker.map(|broker| BrokerMinuteBucket {
            minute_unix: self.minute_unix(day_start_sec),
            foreign_est_net_qty: broker.foreign_est_net_qty,
            top5_foreign_net_qty: broker.top5_foreign_net_qty,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayBounds {
    day_start_sec: i64,
    day_start_ms: i64,
    day_end_ms: i64,
}

impl DayBounds {
    pub fn from_date(kst_date: KstDate) -> Self {
        let day_start_sec = KstTime::from_kst_civil(kst_date, TimeOfDay::MIDNIGHT).unix();
        let day_start_ms = day_start_sec * 1000;
        Self { day_start_sec, day_start_ms, day_end_ms: day_start_ms + DAY_MILLIS }
    }

    pub fn parse(date: u32) -> io::Result<Self> {
        let date_text = date.to_string();
        let kst_date = KstDate::parse_yyyymmdd(&date_text)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("{date}는 날짜가 아니다")))?;
        Ok(Self::from_date(kst_date))
    }

    pub fn day_start_sec(&self) -> i64 {
        self.day_start_sec
    }

    pub fn contains_ms(&self, recv_ms: i64) -> bool {
        recv_ms >= self.day_start_ms && recv_ms < self.day_end_ms
    }

    pub fn minute_from_hhmmss(&self, hhmmss: TimeOfDay) -> usize {
        let at = KstTime::from_unix(self.day_start_sec + i64::from(hhmmss.secs()));
        let bucket = Period::M1.trade_bucket(at).start().unix();
        ((bucket - self.day_start_sec) / 60) as usize
    }

    pub fn minute_from_unix_sec(&self, unix_sec: i64) -> Option<usize> {
        let bucket = Period::M1.trade_bucket(KstTime::from_unix(unix_sec)).start().unix();
        self.minute_index_of_bucket(bucket)
    }

    pub fn minute_from_recv_ms(&self, recv_ms: i64) -> Option<usize> {
        self.minute_from_unix_sec(recv_ms.div_euclid(1000))
    }

    pub fn minute_index_of_bucket(&self, minute_unix: i64) -> Option<usize> {
        let offset = minute_unix - self.day_start_sec;
        if offset < 0 || offset >= (MINUTES_PER_DAY as i64) * 60 {
            return None;
        }
        Some((offset / 60) as usize)
    }
}

#[derive(Clone, Copy, Default)]
struct TickSlot {
    has_ticks: bool,
    whale_won: i128,
    large_won: i128,
    mid_won: i128,
    retail_won: i128,
    total_traded_won: u128,
    tick_count: u64,
    buy_vol: u64,
    sell_vol: u64,
}

#[derive(Clone, Copy)]
struct ProgramSlot {
    net_buy_qty: i64,
    net_buy_amount_million_won: i64,
    buy_amount_million_won: u64,
    sell_amount_million_won: u64,
}

#[derive(Clone, Copy, Default)]
struct MinuteSlot {
    tick: TickSlot,
    program: Option<ProgramSlot>,
    broker: Option<BrokerMinuteSummary>,
}

impl MinuteSlot {
    fn has_any(&self) -> bool {
        self.tick.has_ticks || self.program.is_some() || self.broker.is_some()
    }
}

pub struct StockMinuteFolder {
    minutes: Box<[MinuteSlot]>,
}

impl Default for StockMinuteFolder {
    fn default() -> Self {
        Self::new()
    }
}

impl StockMinuteFolder {
    pub fn new() -> Self {
        Self { minutes: vec![MinuteSlot::default(); MINUTES_PER_DAY].into_boxed_slice() }
    }

    pub fn seed_tick_buckets(&mut self, bounds: DayBounds, buckets: &[TickMinuteBucket]) {
        for bucket in buckets {
            if let Some(idx) = bounds.minute_index_of_bucket(bucket.minute_unix) {
                self.minutes[idx].tick = TickSlot {
                    has_ticks: true,
                    whale_won: bucket.whale_won,
                    large_won: bucket.large_won,
                    mid_won: bucket.mid_won,
                    retail_won: bucket.retail_won,
                    total_traded_won: bucket.total_traded_won,
                    tick_count: bucket.tick_count,
                    buy_vol: bucket.buy_vol,
                    sell_vol: bucket.sell_vol,
                };
            }
        }
    }

    pub fn seed_program_buckets(&mut self, bounds: DayBounds, buckets: &[ProgramMinuteBucket]) {
        for bucket in buckets {
            if let Some(idx) = bounds.minute_index_of_bucket(bucket.minute_unix) {
                self.minutes[idx].program = Some(ProgramSlot {
                    net_buy_qty: bucket.net_buy_qty,
                    net_buy_amount_million_won: bucket.net_buy_amount_million_won,
                    buy_amount_million_won: bucket.buy_amount_million_won,
                    sell_amount_million_won: bucket.sell_amount_million_won,
                });
            }
        }
    }

    pub fn seed_broker_buckets(&mut self, bounds: DayBounds, buckets: &[BrokerMinuteBucket]) {
        for bucket in buckets {
            if let Some(idx) = bounds.minute_index_of_bucket(bucket.minute_unix) {
                self.minutes[idx].broker = Some(BrokerMinuteSummary {
                    foreign_est_net_qty: bucket.foreign_est_net_qty,
                    top5_foreign_net_qty: bucket.top5_foreign_net_qty,
                });
            }
        }
    }

    pub fn add_tick(&mut self, minute_idx: usize, price_won: u64, abs_qty: u64, side: Option<TradeSide>) {
        let value_won = price_won.saturating_mul(abs_qty);
        let slot = &mut self.minutes[minute_idx].tick;
        if let Some(side) = side {
            let signed_won = match side {
                TradeSide::Buy => {
                    slot.buy_vol = slot.buy_vol.saturating_add(abs_qty);
                    i128::from(value_won)
                }
                TradeSide::Sell => {
                    slot.sell_vol = slot.sell_vol.saturating_add(abs_qty);
                    -i128::from(value_won)
                }
            };
            match classify_tick_tier(value_won) {
                TickTier::Whale => slot.whale_won += signed_won,
                TickTier::Large => slot.large_won += signed_won,
                TickTier::Mid => slot.mid_won += signed_won,
                TickTier::Retail => slot.retail_won += signed_won,
            }
        }
        slot.total_traded_won += u128::from(value_won);
        slot.tick_count = slot.tick_count.saturating_add(1);
        slot.has_ticks = true;
    }

    pub fn set_program(&mut self, minute_idx: usize, summary: ProgramMinuteSummary) {
        self.minutes[minute_idx].program = Some(ProgramSlot {
            net_buy_qty: summary.net_buy_qty,
            net_buy_amount_million_won: summary.net_buy_million_won,
            buy_amount_million_won: summary.buy_million_won.max(0) as u64,
            sell_amount_million_won: summary.sell_million_won.max(0) as u64,
        });
    }

    pub fn set_program_raw(
        &mut self,
        minute_idx: usize,
        net_buy_qty: i64,
        net_buy_amount_million_won: i64,
        buy_amount_million_won: u64,
        sell_amount_million_won: u64,
    ) {
        self.minutes[minute_idx].program = Some(ProgramSlot {
            net_buy_qty,
            net_buy_amount_million_won,
            buy_amount_million_won,
            sell_amount_million_won,
        });
    }

    pub fn add_broker(&mut self, minute_idx: usize, foreign_est_net_qty: Option<i64>, top5_foreign_net_qty: i64) {
        let prev_est = self.minutes[minute_idx].broker.and_then(|broker| broker.foreign_est_net_qty);
        self.minutes[minute_idx].broker = Some(BrokerMinuteSummary {
            foreign_est_net_qty: foreign_est_net_qty.or(prev_est),
            top5_foreign_net_qty,
        });
    }

    pub fn into_tick_buckets(self, bounds: DayBounds) -> Vec<TickMinuteBucket> {
        let day_start = bounds.day_start_sec();
        let mut out = Vec::new();
        for (minute, slot) in self.minutes.iter().enumerate() {
            if !slot.tick.has_ticks {
                continue;
            }
            out.push(TickMinuteBucket {
                minute_unix: day_start + (minute as i64) * 60,
                whale_won: slot.tick.whale_won,
                large_won: slot.tick.large_won,
                mid_won: slot.tick.mid_won,
                retail_won: slot.tick.retail_won,
                total_traded_won: slot.tick.total_traded_won,
                tick_count: slot.tick.tick_count,
                buy_vol: slot.tick.buy_vol,
                sell_vol: slot.tick.sell_vol,
            });
        }
        out
    }

    pub fn into_program_buckets(self, bounds: DayBounds) -> Vec<ProgramMinuteBucket> {
        let day_start = bounds.day_start_sec();
        let mut out = Vec::new();
        for (minute, slot) in self.minutes.iter().enumerate() {
            let Some(program) = slot.program else { continue };
            out.push(ProgramMinuteBucket {
                minute_unix: day_start + (minute as i64) * 60,
                net_buy_amount_million_won: program.net_buy_amount_million_won,
                net_buy_qty: program.net_buy_qty,
                buy_amount_million_won: program.buy_amount_million_won,
                sell_amount_million_won: program.sell_amount_million_won,
            });
        }
        out
    }

    pub fn into_broker_buckets(self, bounds: DayBounds) -> Vec<BrokerMinuteBucket> {
        let day_start = bounds.day_start_sec();
        let mut out = Vec::new();
        for (minute, slot) in self.minutes.iter().enumerate() {
            let Some(broker) = slot.broker else { continue };
            out.push(BrokerMinuteBucket {
                minute_unix: day_start + (minute as i64) * 60,
                foreign_est_net_qty: broker.foreign_est_net_qty,
                top5_foreign_net_qty: broker.top5_foreign_net_qty,
            });
        }
        out
    }

    pub fn into_rows(self, symbol: &str) -> Vec<MicroMinuteRow> {
        let mut rows = Vec::new();
        for (minute, slot) in self.minutes.iter().enumerate() {
            if !slot.has_any() {
                continue;
            }
            rows.push(MicroMinuteRow {
                symbol: symbol.to_owned(),
                minute: minute as i32,
                tick: TickMinuteSummary {
                    trades: clamp_u64_to_i64(slot.tick.tick_count),
                    buy_volume: clamp_u64_to_i64(slot.tick.buy_vol),
                    sell_volume: clamp_u64_to_i64(slot.tick.sell_vol),
                    total_traded_won: clamp_u128_to_i64(slot.tick.total_traded_won),
                    whale_net_won: clamp_i128_to_i64(slot.tick.whale_won),
                    large_net_won: clamp_i128_to_i64(slot.tick.large_won),
                    mid_net_won: clamp_i128_to_i64(slot.tick.mid_won),
                    retail_net_won: clamp_i128_to_i64(slot.tick.retail_won),
                },
                program: slot.program.map(|program| {
                    ProgramMinuteSummary::from_raw(
                        program.net_buy_qty,
                        program.net_buy_amount_million_won,
                        program.buy_amount_million_won,
                        program.sell_amount_million_won,
                    )
                }),
                broker: slot.broker,
            });
        }
        rows
    }
}

fn clamp_i128_to_i64(value: i128) -> i64 {
    value.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
}

fn clamp_u128_to_i64(value: u128) -> i64 {
    value.min(i64::MAX as u128) as i64
}

fn clamp_u64_to_i64(value: u64) -> i64 {
    value.min(i64::MAX as u64) as i64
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
    fn schema_columns_are_unique_and_delta_flag_matches() {
        let names: Vec<&str> = SCHEMA_COLUMNS.iter().map(|col| col.name).collect();
        let unique: BTreeSet<&str> = names.iter().copied().collect();
        assert_eq!(unique.len(), SCHEMA_COLUMNS.len());
        assert!(!is_delta_encoded(COL_SYMBOL));
        for col in &SCHEMA_COLUMNS[1..] {
            assert!(is_delta_encoded(col.name), "{}", col.name);
        }
        assert!(!is_delta_encoded("unknown_column"));
    }

    #[test]
    fn folder_accumulates_ticks_programs_and_brokers_with_carry_forward() {
        let bounds = DayBounds::parse(20_261_124).unwrap();
        let mut folder = StockMinuteFolder::new();
        let m_open = bounds.minute_from_hhmmss(parse_hhmmss("090005").unwrap());
        let m_grace = bounds.minute_from_hhmmss(parse_hhmmss("200004").unwrap());
        assert_eq!(m_open, 540);
        assert_eq!(m_grace, 1199);

        folder.add_tick(m_open, 100_000, 1_500, Some(TradeSide::Buy));
        folder.add_tick(m_open, 100_000, 50, None);
        folder.set_program(m_open, ProgramMinuteSummary::from_raw(200, 15, 25, 10));
        folder.add_broker(m_open, Some(500), 300);
        folder.add_broker(m_open, None, 450);

        let rows = folder.into_rows("005930");
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        let tick = row.tick_bucket(bounds.day_start_sec()).unwrap();
        assert_eq!(tick.whale_won, 150_000_000);
        assert_eq!(tick.total_traded_won, 155_000_000);
        assert_eq!(tick.tick_count, 2);
        assert_eq!(tick.buy_vol, 1_500);
        let prog = row.program_bucket(bounds.day_start_sec()).unwrap();
        assert_eq!(prog.net_buy_qty, 200);
        assert_eq!(prog.net_buy_amount_million_won, 15);
        let broker = row.broker_bucket(bounds.day_start_sec()).unwrap();
        assert_eq!(broker.foreign_est_net_qty, Some(500));
        assert_eq!(broker.top5_foreign_net_qty, 450);
    }
}
