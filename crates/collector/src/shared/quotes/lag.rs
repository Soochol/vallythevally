use crate::protocol::QuoteLagMinute;

pub const LATE_SECS: u32 = 10;
const LONGEST_SECS: u32 = 600;
const CLOCK_AHEAD_SECS: u32 = 5;
const MINUTE_MS: i64 = 60_000;
const RENEW_LATE_SECS: u32 = 5;
const RENEW_LATE_FOR_MS: i64 = 3_000;
const RENEW_LATE_BOOKS: u32 = 20;
const LATE_REPORT_EVERY_MS: i64 = 1_000;

pub fn behind_secs(received_sec: u32, book_sec: u32) -> Option<u32> {
    match received_sec.checked_sub(book_sec) {
        Some(secs) => (secs <= LONGEST_SECS).then_some(secs),
        None => (book_sec - received_sec <= CLOCK_AHEAD_SECS).then_some(0),
    }
}

pub fn late_behind_secs(received_sec: u32, book_sec: u32) -> Option<u32> {
    behind_secs(received_sec, book_sec).filter(|secs| *secs >= RENEW_LATE_SECS)
}

struct LateRun {
    since_ms: i64,
    books: u32,
    reported_ms: Option<i64>,
    latest_book_sec: u32,
}

#[derive(Default)]
pub struct LateWatch {
    run: Option<LateRun>,
}

impl LateWatch {
    pub fn note(&mut self, recv_ms: i64, received_sec: u32, book_sec: u32) -> Option<u32> {
        let behind = behind_secs(received_sec, book_sec)?;
        if behind < RENEW_LATE_SECS {
            self.run = None;
            return None;
        }
        let run = self.run.get_or_insert(LateRun { since_ms: recv_ms, books: 0, reported_ms: None, latest_book_sec: book_sec });
        run.books += 1;
        run.latest_book_sec = book_sec;
        let lasted = run.books >= RENEW_LATE_BOOKS && recv_ms - run.since_ms >= RENEW_LATE_FOR_MS;
        if !lasted || run.reported_ms.is_some_and(|at_ms| recv_ms - at_ms < LATE_REPORT_EVERY_MS) {
            return None;
        }
        run.reported_ms = Some(recv_ms);
        Some(behind)
    }

    pub fn take_lost_from_sec(&mut self) -> Option<u32> {
        self.run.take().map(|run| run.latest_book_sec)
    }
}

pub struct QuoteLagMeter {
    minute: i64,
    books_by_secs: Box<[u32]>,
    books: u32,
}

impl QuoteLagMeter {
    pub fn starting_at(now_ms: i64) -> QuoteLagMeter {
        QuoteLagMeter { minute: now_ms.div_euclid(MINUTE_MS), books_by_secs: vec![0; LONGEST_SECS as usize + 1].into_boxed_slice(), books: 0 }
    }

    pub fn note(&mut self, received_sec: u32, book_sec: u32) {
        let Some(secs) = behind_secs(received_sec, book_sec) else { return };
        self.books_by_secs[secs as usize] += 1;
        self.books += 1;
    }

    pub fn advance_to(&mut self, now_ms: i64) -> Option<QuoteLagMinute> {
        let minute = now_ms.div_euclid(MINUTE_MS);
        if minute <= self.minute {
            return None;
        }
        let ended = std::mem::replace(&mut self.minute, minute);
        if self.books == 0 {
            return None;
        }
        let summary = QuoteLagMinute { minute: ended, books: self.books, median_secs: self.median_secs(), max_secs: self.max_secs() };
        self.books_by_secs.fill(0);
        self.books = 0;
        Some(summary)
    }

    fn median_secs(&self) -> u32 {
        let half = self.books.div_ceil(2);
        let mut seen = 0;
        let middle = self.books_by_secs.iter().position(|books| {
            seen += books;
            seen >= half
        });
        middle.map_or(0, |secs| secs as u32)
    }

    fn max_secs(&self) -> u32 {
        self.books_by_secs.iter().rposition(|books| *books > 0).map_or(0, |secs| secs as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NINE: i64 = 1_798_502_400_000;
    const NINE_SEC: u32 = 9 * 3600;

    #[test]
    fn a_minute_reports_the_middle_and_the_latest_book_once_it_ends() {
        let mut meter = QuoteLagMeter::starting_at(NINE);
        for late in [0, 1, 15, 15, 37] {
            meter.note(NINE_SEC + 40, NINE_SEC + 40 - late);
        }
        assert_eq!(meter.advance_to(NINE + 59_999), None);
        assert_eq!(meter.advance_to(NINE + 60_000), Some(QuoteLagMinute { minute: NINE / 60_000, books: 5, median_secs: 15, max_secs: 37 }));
        meter.note(NINE_SEC + 61, NINE_SEC + 61);
        assert_eq!(meter.advance_to(NINE + 180_000), Some(QuoteLagMinute { minute: NINE / 60_000 + 1, books: 1, median_secs: 0, max_secs: 0 }));
        assert_eq!(meter.advance_to(NINE + 240_000), None);
    }

    #[test]
    fn books_that_stay_late_for_three_seconds_are_reported_once_a_second() {
        let mut watch = LateWatch::default();
        let reports: Vec<(i64, u32)> = (0..50)
            .filter_map(|step| {
                let at_ms = step * 100;
                let received_sec = NINE_SEC + 40 + (at_ms / 1000) as u32;
                watch.note(NINE + at_ms, received_sec, received_sec - 7).map(|behind| (at_ms, behind))
            })
            .collect();
        assert_eq!(reports, [(3_000, 7), (4_000, 7)]);
        assert_eq!(watch.take_lost_from_sec(), Some(NINE_SEC + 44 - 7));
        assert_eq!(watch.take_lost_from_sec(), None);
    }

    #[test]
    fn one_book_on_time_starts_the_count_over_and_a_book_from_another_session_does_not() {
        let mut watch = LateWatch::default();
        for step in 0..29 {
            assert_eq!(watch.note(NINE + step * 100, NINE_SEC + 40, NINE_SEC + 30), None);
        }
        assert_eq!(watch.note(NINE + 2_900, NINE_SEC + 40, NINE_SEC - LONGEST_SECS), None);
        assert_eq!(watch.note(NINE + 3_000, NINE_SEC + 40, NINE_SEC + 30), Some(10));
        assert_eq!(watch.note(NINE + 3_100, NINE_SEC + 40, NINE_SEC + 38), None);
        assert_eq!(watch.take_lost_from_sec(), None);
        assert_eq!(watch.note(NINE + 9_000, NINE_SEC + 46, NINE_SEC + 30), None);
    }

    #[test]
    fn a_book_from_a_slightly_fast_clock_is_on_time_and_a_book_from_another_session_is_not_counted() {
        let mut meter = QuoteLagMeter::starting_at(NINE);
        meter.note(NINE_SEC, NINE_SEC + 2);
        meter.note(NINE_SEC, NINE_SEC - LONGEST_SECS - 1);
        meter.note(NINE_SEC, 20 * 3600);
        assert_eq!(meter.advance_to(NINE + 60_000), Some(QuoteLagMinute { minute: NINE / 60_000, books: 1, median_secs: 0, max_secs: 0 }));
    }
}
