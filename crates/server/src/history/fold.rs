use std::fmt;

use domain::{KstDate, KstTime, Ohlcv, Period, Price, TimeOfDay, Volume};

use crate::market_source::PeriodBar;

use super::codec::{MINUTES_PER_DAY, MinuteBar};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FoldError {
    NotMinutePeriod(Period),
    InvalidMinute(u16),
    NotAscending { prev: u16, next: u16 },
    ZeroPrice { minute: u16 },
    InvalidOhlc { minute: u16 },
}

impl fmt::Display for FoldError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FoldError::NotMinutePeriod(period) => write!(f, "period is not a minute period: {}", period.as_wire()),
            FoldError::InvalidMinute(minute) => write!(f, "minute out of range: {minute}"),
            FoldError::NotAscending { prev, next } => write!(f, "minutes are not strictly ascending: {prev} -> {next}"),
            FoldError::ZeroPrice { minute } => write!(f, "zero price in minute bar {minute}"),
            FoldError::InvalidOhlc { minute } => write!(f, "invalid ohlc in minute bar {minute}"),
        }
    }
}

impl std::error::Error for FoldError {}

pub fn fold_minute_day(day: KstDate, period: Period, bars: &[MinuteBar]) -> Result<Vec<PeriodBar>, FoldError> {
    if period.minutes().is_none() {
        return Err(FoldError::NotMinutePeriod(period));
    }
    let mut rows: Vec<PeriodBar> = Vec::new();
    let mut prev_minute: Option<u16> = None;
    for bar in bars {
        if bar.minute >= MINUTES_PER_DAY {
            return Err(FoldError::InvalidMinute(bar.minute));
        }
        if let Some(prev) = prev_minute && bar.minute <= prev {
            return Err(FoldError::NotAscending { prev, next: bar.minute });
        }
        prev_minute = Some(bar.minute);

        let open = Price::from_centi(bar.open).ok_or(FoldError::ZeroPrice { minute: bar.minute })?;
        let high = Price::from_centi(bar.high).ok_or(FoldError::ZeroPrice { minute: bar.minute })?;
        let low = Price::from_centi(bar.low).ok_or(FoldError::ZeroPrice { minute: bar.minute })?;
        let close = Price::from_centi(bar.close).ok_or(FoldError::ZeroPrice { minute: bar.minute })?;
        let ohlcv = Ohlcv::try_new(open, high, low, close, Volume(bar.volume)).map_err(|_| FoldError::InvalidOhlc { minute: bar.minute })?;

        let start = TimeOfDay::hms(u32::from(bar.minute / 60), u32::from(bar.minute % 60), 0)
            .ok_or(FoldError::InvalidMinute(bar.minute))?;
        let bucket = period.trade_bucket(KstTime::from_kst_civil(day, start));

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
                .map_err(|_| FoldError::InvalidOhlc { minute: bar.minute })?;
            }
            None => rows.push(PeriodBar { bucket, ohlcv }),
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn make_session_bars(start_minute: u16, end_minute_exclusive: u16) -> Vec<MinuteBar> {
        let mut bars = Vec::new();
        for minute in start_minute..end_minute_exclusive {
            if minute % 7 == 0 {
                continue;
            }
            let base = 7_000_000 + u64::from(minute) * 1_000;
            let open = base;
            let close = if minute % 2 == 0 { base + 500 } else { base - 500 };
            let high = open.max(close) + 1_200;
            let low = open.min(close) - 800;
            let volume = 100 + u64::from(minute);
            bars.push(MinuteBar {
                minute,
                open,
                high,
                low,
                close,
                volume,
                value: (close / 100) * volume,
            });
        }
        bars
    }

    fn reference_fold(day: KstDate, period: Period, bars: &[MinuteBar]) -> Vec<PeriodBar> {
        let mut grouped: BTreeMap<domain::Bucket, Vec<&MinuteBar>> = BTreeMap::new();
        for bar in bars {
            let start = TimeOfDay::hms(u32::from(bar.minute / 60), u32::from(bar.minute % 60), 0).unwrap();
            let bucket = period.trade_bucket(KstTime::from_kst_civil(day, start));
            grouped.entry(bucket).or_default().push(bar);
        }
        grouped
            .into_iter()
            .map(|(bucket, group)| {
                let open = Price::from_centi(group.first().unwrap().open).unwrap();
                let close = Price::from_centi(group.last().unwrap().close).unwrap();
                let high = Price::from_centi(group.iter().map(|b| b.high).max().unwrap()).unwrap();
                let low = Price::from_centi(group.iter().map(|b| b.low).min().unwrap()).unwrap();
                let volume = Volume(group.iter().fold(0u64, |acc, b| acc.saturating_add(b.volume)));
                PeriodBar {
                    bucket,
                    ohlcv: Ohlcv::try_new(open, high, low, close, volume).unwrap(),
                }
            })
            .collect()
    }

    #[test]
    fn folds_all_minute_periods_for_krx_and_nxt_sessions() {
        let day = KstDate::new(2026, 11, 6).unwrap();
        let krx = make_session_bars(9 * 60, 15 * 60 + 31);
        let nxt = make_session_bars(8 * 60, 20 * 60);
        let periods = [
            Period::M1,
            Period::M3,
            Period::M5,
            Period::M10,
            Period::M15,
            Period::M30,
            Period::M60,
        ];
        for (label, session) in [("krx", &krx), ("nxt", &nxt)] {
            for period in periods {
                let got = fold_minute_day(day, period, session).unwrap();
                let expected = reference_fold(day, period, session);
                assert_eq!(got, expected, "{label} {period:?}");
                for row in &got {
                    assert_eq!(row.bucket.start().kst_date(), day, "{label} {period:?}");
                }
            }
        }
    }

    #[test]
    fn rejects_non_minute_periods_and_invalid_inputs() {
        let day = KstDate::new(2026, 11, 6).unwrap();
        for period in [Period::Day, Period::Week, Period::Month, Period::Quarter, Period::Year] {
            assert_eq!(fold_minute_day(day, period, &[]), Err(FoldError::NotMinutePeriod(period)));
        }
        let bar = MinuteBar {
            minute: 540,
            open: 100,
            high: 110,
            low: 90,
            close: 105,
            volume: 10,
            value: 10,
        };
        assert_eq!(
            fold_minute_day(day, Period::M5, &[MinuteBar { open: 0, low: 0, ..bar }]),
            Err(FoldError::ZeroPrice { minute: 540 })
        );
        assert_eq!(
            fold_minute_day(day, Period::M5, &[MinuteBar { high: 95, ..bar }]),
            Err(FoldError::InvalidOhlc { minute: 540 })
        );
        assert_eq!(
            fold_minute_day(day, Period::M5, &[bar, bar]),
            Err(FoldError::NotAscending { prev: 540, next: 540 })
        );
        assert_eq!(
            fold_minute_day(day, Period::M5, &[MinuteBar { minute: 1440, ..bar }]),
            Err(FoldError::InvalidMinute(1440))
        );
    }

    #[test]
    fn folding_two_days_separately_never_crosses_day_boundaries() {
        let day1 = KstDate::new(2026, 11, 5).unwrap();
        let day2 = KstDate::new(2026, 11, 6).unwrap();
        let late = vec![MinuteBar {
            minute: 23 * 60 + 55,
            open: 10_000,
            high: 10_100,
            low: 9_900,
            close: 10_050,
            volume: 50,
            value: 5_025,
        }];
        let early = vec![MinuteBar {
            minute: 5,
            open: 10_200,
            high: 10_300,
            low: 10_100,
            close: 10_250,
            volume: 60,
            value: 6_150,
        }];
        let folded1 = fold_minute_day(day1, Period::M60, &late).unwrap();
        let folded2 = fold_minute_day(day2, Period::M60, &early).unwrap();
        assert_eq!(folded1.len(), 1);
        assert_eq!(folded2.len(), 1);
        assert_eq!(folded1[0].bucket.start().kst_date(), day1);
        assert_eq!(folded2[0].bucket.start().kst_date(), day2);
        assert_ne!(folded1[0].bucket, folded2[0].bucket);
    }
}
