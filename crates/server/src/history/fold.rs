use domain::{KstTime, Ohlcv, Period, TimeOfDay, Volume};

use crate::market_source::PeriodBar;

use super::types::{HistoryError, MinuteDay};

pub fn fold_minute_day(period: Period, minute_day: &MinuteDay) -> Result<Vec<PeriodBar>, HistoryError> {
    if period.minutes().is_none() {
        return Err(HistoryError::NotMinutePeriod(period));
    }
    let day = minute_day.day();
    let mut rows: Vec<PeriodBar> = Vec::new();
    for bar in minute_day.bars() {
        let minute = bar.minute();
        let start = TimeOfDay::hms(u32::from(minute.hour()), u32::from(minute.minute()), 0)
            .ok_or(HistoryError::InvalidMinute(minute.get()))?;
        let bucket = period.bucket(KstTime::from_kst_civil(day, start));
        let ohlcv = bar.ohlcv();
        match rows.last_mut().filter(|last| last.bucket == bucket) {
            Some(last) => {
                let (a, b) = (last.ohlcv, ohlcv);
                last.ohlcv = Ohlcv::try_new(
                    a.open(),
                    a.high().max(b.high()),
                    a.low().min(b.low()),
                    b.close(),
                    Volume(a.volume().0.saturating_add(b.volume().0)),
                )
                .map_err(|e| HistoryError::Corrupt(e.to_string()))?;
            }
            None => rows.push(PeriodBar { bucket, ohlcv }),
        }
    }
    Ok(rows)
}
