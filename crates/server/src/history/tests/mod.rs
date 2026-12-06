mod codec_fold;
mod read_write;
mod rebuild;
mod schema_open;

use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use tempfile::TempDir;

use super::{HistoryWriter, MinuteBar, MinuteDay, MinuteOfDay};

pub(super) fn d(year: i32, month: u8, day: u8) -> KstDate {
    KstDate::new(year, month, day).unwrap()
}

pub(super) fn code(raw: &str) -> StockCode {
    StockCode::parse(raw).unwrap()
}

pub(super) fn price(centi: u64) -> Price {
    Price::from_centi(centi).unwrap()
}

pub(super) fn ohlcv(open: u64, high: u64, low: u64, close: u64, volume: u64) -> Ohlcv {
    Ohlcv::try_new(price(open), price(high), price(low), price(close), Volume(volume)).unwrap()
}

pub(super) fn minute_bar(minute: u16, open: u64, high: u64, low: u64, close: u64, volume: u64, traded_won: u64) -> MinuteBar {
    MinuteBar::new(MinuteOfDay::new(minute).unwrap(), ohlcv(open, high, low, close, volume), traded_won)
}

pub(super) fn sample_minute_day(day: KstDate, base_centi: u64) -> MinuteDay {
    let bars = vec![
        minute_bar(540, base_centi, base_centi + 200, base_centi.saturating_sub(100).max(1), base_centi + 100, 100, 100_000),
        minute_bar(541, base_centi + 100, base_centi + 300, base_centi, base_centi + 200, 200, 200_000),
    ];
    MinuteDay::new(day, bars).unwrap()
}

pub(super) async fn open_temp_writer() -> (TempDir, std::path::PathBuf, HistoryWriter) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("history.db");
    let writer = HistoryWriter::open(&path).await.unwrap();
    (dir, path, writer)
}
