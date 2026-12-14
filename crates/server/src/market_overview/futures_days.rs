use std::path::Path;

use domain::KstTime;

use super::samples::SampleBook;
use super::session::{futures_closing_sample_from, is_futures_close_confirm_window, observation_day};
use crate::market_source::IndexFutures;

pub use crate::shared_data::futures_days::{FUTURES_DAYS_FILE, FUTURES_DAYS_FOLDER, FuturesDayRecord, MAX_RETAINED_DAYS, ledger_path, parse_records, read_records, record_day};

pub fn confirm_futures_day(samples: &SampleBook, root: &Path, mark: KstTime, now: KstTime) {
    if !is_futures_close_confirm_window(mark) {
        return;
    }
    let day = observation_day(now);
    if samples.futures_day_confirmed(day, IndexFutures::Kospi200) {
        return;
    }
    let Some(sample) = samples.latest_futures(now, IndexFutures::Kospi200).filter(|sample| sample.at >= futures_closing_sample_from(day).unix()) else {
        return;
    };
    let Some(record) = FuturesDayRecord::from_sample(day, &sample) else {
        return;
    };
    match record_day(&ledger_path(root), record) {
        Ok(_) => samples.mark_futures_day_confirmed(day, IndexFutures::Kospi200),
        Err(e) => tracing::error!(error = %e, "지수선물 일별 원장을 쓰지 못했습니다"),
    }
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::super::samples::{Sample, SampleValue};
    use super::*;
    use crate::api::Market;

    fn futures_sample(at: KstTime) -> Sample {
        Sample {
            at: at.unix(),
            received_at: at.unix(),
            market: Market::Kospi,
            value: SampleValue::Futures {
                index: IndexFutures::Kospi200,
                individual_million_won: -1,
                foreign_million_won: 2,
                institution_million_won: -1,
                individual_contracts: None,
                foreign_contracts: None,
                institution_contracts: None,
            },
        }
    }

    #[tokio::test]
    async fn confirm_futures_day_ignores_a_sample_taken_before_the_close_and_records_the_first_one_after() {
        let tmp = tempfile::tempdir().unwrap();
        let observed = KstDate::new(2026, 11, 9).unwrap();
        let at = |hour, minute| KstTime::from_kst_civil(observed, domain::TimeOfDay::hms(hour, minute, 0).unwrap());
        let book = SampleBook::default();
        book.open(tmp.path().join("samples"), at(10, 0)).await;
        book.record(at(10, 0), futures_sample(at(10, 0)), book.ticket()).await;

        confirm_futures_day(&book, tmp.path(), at(18, 0), at(18, 0));
        assert!(!book.futures_day_confirmed(observed, IndexFutures::Kospi200));
        assert!(read_records(&ledger_path(tmp.path())).unwrap().is_none());

        book.record(at(15, 45), futures_sample(at(15, 45)), book.ticket()).await;
        confirm_futures_day(&book, tmp.path(), at(16, 9), at(16, 9));
        assert!(!book.futures_day_confirmed(observed, IndexFutures::Kospi200));

        confirm_futures_day(&book, tmp.path(), at(16, 10), at(16, 10));
        assert!(book.futures_day_confirmed(observed, IndexFutures::Kospi200));
        let (rows, _) = read_records(&ledger_path(tmp.path())).unwrap().unwrap();
        assert_eq!((rows.len(), rows[0].closed_at), (1, at(15, 45).unix()));
    }
}
