use crate::protocol::QuoteLagMinute;

pub const LATE_SECS: u32 = 10;
const LONGEST_SECS: u32 = 600;
const CLOCK_AHEAD_SECS: u32 = 5;
const MINUTE_MS: i64 = 60_000;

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
        let secs = match received_sec.checked_sub(book_sec) {
            Some(secs) if secs <= LONGEST_SECS => secs,
            None if book_sec - received_sec <= CLOCK_AHEAD_SECS => 0,
            _ => return,
        };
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
    fn a_book_from_a_slightly_fast_clock_is_on_time_and_a_book_from_another_session_is_not_counted() {
        let mut meter = QuoteLagMeter::starting_at(NINE);
        meter.note(NINE_SEC, NINE_SEC + 2);
        meter.note(NINE_SEC, NINE_SEC - LONGEST_SECS - 1);
        meter.note(NINE_SEC, 20 * 3600);
        assert_eq!(meter.advance_to(NINE + 60_000), Some(QuoteLagMinute { minute: NINE / 60_000, books: 1, median_secs: 0, max_secs: 0 }));
    }
}
