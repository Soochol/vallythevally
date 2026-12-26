use domain::{KstTime, Ohlcv, Period, Volume, Won};

use super::bars::PeriodBar;

pub const MAX_STAGNANT_ROLLUP_PAGES: usize = 8;
pub const MAX_REPEATED_ROLLUP_CURSOR: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RollupStalled;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RollupStep {
    More,
    Ready {
        rows: Vec<PeriodBar>,
        carry: Vec<PeriodBar>,
        next_before: Option<KstTime>,
    },
}

#[derive(Debug, Clone)]
pub struct RollupState {
    target: Period,
    before: Option<KstTime>,
    pending: Vec<PeriodBar>,
    oldest: Option<KstTime>,
    cursor: Option<String>,
    stagnant: usize,
    repeated: usize,
}

impl RollupState {
    pub fn new(target: Period, before: Option<KstTime>, pending: Vec<PeriodBar>, cursor: Option<&str>) -> Self {
        let oldest = pending.first().map(|bar| bar.bucket.start()).or(before);
        RollupState {
            target,
            before,
            pending,
            oldest,
            cursor: cursor.map(str::to_owned),
            stagnant: 0,
            repeated: 0,
        }
    }

    pub fn push_page(
        &mut self,
        page_rows: Vec<PeriodBar>,
        next_cursor: Option<&str>,
        can_split_oldest: bool,
    ) -> Result<RollupStep, RollupStalled> {
        let mut combined: Vec<PeriodBar> = page_rows
            .into_iter()
            .filter(|row| self.before.is_none_or(|t| row.bucket.start() < t))
            .collect();
        combined.extend(std::mem::take(&mut self.pending));
        combined.sort_by_key(|row| row.bucket);
        combined.dedup_by_key(|row| row.bucket);
        let hold_oldest = next_cursor.is_some() && can_split_oldest;
        let pending_end = combined
            .first()
            .filter(|row| hold_oldest && row.bucket.start() != self.target.bucket(row.bucket.start()).start())
            .map_or(0, |row| {
                let oldest_bucket = self.target.bucket(row.bucket.start());
                combined.partition_point(|bar| self.target.bucket(bar.bucket.start()) == oldest_bucket)
            });
        self.pending = combined.drain(..pending_end).collect();
        let rolled = rollup_rows(self.target, &combined);
        if !rolled.is_empty() || next_cursor.is_none() {
            let carry = if next_cursor.is_some() {
                std::mem::take(&mut self.pending)
            } else {
                self.pending.clear();
                Vec::new()
            };
            let next_before = rolled.first().map(|row| row.bucket.start()).or(self.before);
            return Ok(RollupStep::Ready { rows: rolled, carry, next_before });
        }
        let cursor = next_cursor.expect("next_cursor present when continuing");
        let oldest = self.pending.first().map(|bar| bar.bucket.start());
        if oldest.is_some_and(|t| self.oldest.is_none_or(|old| t < old)) {
            self.oldest = oldest;
            self.stagnant = 0;
            self.repeated = 0;
        } else {
            self.stagnant += 1;
            self.repeated = if self.cursor.as_deref() == Some(cursor) { self.repeated + 1 } else { 0 };
        }
        self.cursor = Some(cursor.to_owned());
        if self.stagnant >= MAX_STAGNANT_ROLLUP_PAGES || self.repeated >= MAX_REPEATED_ROLLUP_CURSOR {
            Err(RollupStalled)
        } else {
            Ok(RollupStep::More)
        }
    }
}

pub fn rollup_rows(target: Period, source_rows: &[PeriodBar]) -> Vec<PeriodBar> {
    let mut rolled: Vec<PeriodBar> = Vec::new();
    for source in source_rows {
        let bucket = target.bucket(source.bucket.start());
        if let Some(last) = rolled.last_mut().filter(|last| last.bucket == bucket) {
            let (a, b) = (last.ohlcv, source.ohlcv);
            last.ohlcv = Ohlcv::try_new(
                a.open(),
                a.high().max(b.high()),
                a.low().min(b.low()),
                b.close(),
                Volume(a.volume().0.saturating_add(b.volume().0)),
            )
            .expect("source bar OHLCV rollup")
            .with_traded(a.traded().zip(b.traded()).map(|(x, y)| Won(x.0.saturating_add(y.0))));
        } else {
            rolled.push(PeriodBar { bucket, ohlcv: source.ohlcv });
        }
    }
    rolled
}

#[cfg(test)]
mod tests {
    use domain::{KstDate, Price, TimeOfDay};

    use super::*;

    fn bar(day: KstDate, hour: u32, o: u64, h: u64, l: u64, c: u64, v: u64) -> PeriodBar {
        let t = KstTime::from_kst_civil(day, TimeOfDay::hms(hour, 0, 0).unwrap());
        let p = |won: u64| Price::from_centi(won * 100).unwrap();
        PeriodBar {
            bucket: Period::M60.bucket(t),
            ohlcv: Ohlcv::try_new(p(o), p(h), p(l), p(c), Volume(v)).unwrap(),
        }
    }

    #[test]
    fn can_split_oldest_false_emits_morning_bucket_with_next_cursor() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let page = vec![
            bar(day, 9, 100, 110, 90, 105, 10),
            bar(day, 10, 105, 120, 100, 115, 20),
            bar(day, 11, 115, 118, 95, 112, 30),
            bar(day, 12, 112, 130, 110, 125, 40),
        ];

        let mut held = RollupState::new(Period::M240, None, Vec::new(), None);
        let RollupStep::Ready { rows: held_rows, carry, .. } = held.push_page(page.clone(), Some("k1"), true).unwrap() else {
            panic!("expected ready");
        };
        assert_eq!(held_rows.len(), 1);
        assert_eq!(held_rows[0].bucket.start(), KstTime::from_kst_civil(day, TimeOfDay::hms(12, 0, 0).unwrap()));
        assert_eq!(carry.len(), 3);

        let mut unsplit = RollupState::new(Period::M240, None, Vec::new(), None);
        let RollupStep::Ready { rows, carry, next_before } = unsplit.push_page(page, Some("k1"), false).unwrap() else {
            panic!("expected ready");
        };
        assert!(carry.is_empty());
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].bucket.start(), KstTime::from_kst_civil(day, TimeOfDay::hms(8, 0, 0).unwrap()));
        assert_eq!(next_before, Some(rows[0].bucket.start()));
        assert_eq!(rows[0].ohlcv.open().centi(), 10_000);
        assert_eq!(rows[0].ohlcv.high().centi(), 12_000);
        assert_eq!(rows[0].ohlcv.low().centi(), 9_000);
        assert_eq!(rows[0].ohlcv.close().centi(), 11_200);
        assert_eq!(rows[0].ohlcv.volume(), Volume(60));
    }

    #[test]
    fn none_cursor_always_flushes_pending_and_clears_carry() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let mut state = RollupState::new(Period::M240, None, Vec::new(), None);
        assert_eq!(state.push_page(vec![bar(day, 9, 100, 110, 90, 105, 10)], Some("k1"), true), Ok(RollupStep::More));
        let RollupStep::Ready { rows, carry, .. } = state.push_page(Vec::new(), None, true).unwrap() else {
            panic!("expected ready on terminal page");
        };
        assert!(carry.is_empty());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].bucket.start(), KstTime::from_kst_civil(day, TimeOfDay::hms(8, 0, 0).unwrap()));
    }

    #[test]
    fn stagnation_and_repeated_cursor_guards_stall() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let mut repeated = RollupState::new(Period::M240, None, Vec::new(), None);
        assert_eq!(repeated.push_page(vec![bar(day, 11, 100, 110, 90, 105, 10)], Some("same"), true), Ok(RollupStep::More));
        assert_eq!(repeated.push_page(vec![bar(day, 11, 100, 110, 90, 105, 10)], Some("same"), true), Ok(RollupStep::More));
        assert_eq!(repeated.push_page(vec![bar(day, 11, 100, 110, 90, 105, 10)], Some("same"), true), Ok(RollupStep::More));
        assert_eq!(repeated.push_page(vec![bar(day, 11, 100, 110, 90, 105, 10)], Some("same"), true), Err(RollupStalled));

        let mut stagnant = RollupState::new(Period::M240, None, Vec::new(), None);
        assert_eq!(stagnant.push_page(vec![bar(day, 11, 100, 110, 90, 105, 10)], Some("c0"), true), Ok(RollupStep::More));
        for i in 1..MAX_STAGNANT_ROLLUP_PAGES {
            assert_eq!(stagnant.push_page(Vec::new(), Some(&format!("c{i}")), true), Ok(RollupStep::More));
        }
        assert_eq!(stagnant.push_page(Vec::new(), Some("c_end"), true), Err(RollupStalled));
    }

    #[test]
    fn a_rolled_bar_has_a_traded_value_only_when_every_source_bar_has_one() {
        let day = |month, date| KstDate::new(2026, month, date).unwrap();
        let month = |date: KstDate, traded: Option<u64>| {
            let mut row = bar(date, 9, 100, 110, 90, 105, 10);
            row.ohlcv = row.ohlcv.with_traded(traded.map(Won));
            row
        };
        let rows = rollup_rows(Period::Quarter, &[month(day(1, 2), Some(5)), month(day(2, 2), Some(7)), month(day(4, 1), Some(5)), month(day(5, 4), None)]);
        assert_eq!(rows.iter().map(|row| row.ohlcv.traded()).collect::<Vec<_>>(), [Some(Won(12)), None]);
    }
}
