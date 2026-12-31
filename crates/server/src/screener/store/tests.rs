use std::collections::HashSet;
use std::num::NonZeroU64;
use std::path::Path;

use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use duckdb::{Config, Connection, params};

use crate::api::{ExcludeKind, Market};
use crate::kiwoom::wire::{MillionWon, ScreenerListing};
use crate::shared_data::daily_micro_dir;

use super::export::finalize_staged_copy;
use super::schema::{PREVIOUS_READ_ONLY_SCHEMA_VERSION, SCHEMA_VERSION, connect, stored_version, wal_extension};
use super::*;

#[cfg(test)]
mod generation_tests {
    use super::*;

    #[test]
    fn same_day_rewrites_listing_calendar_and_refetch_changes_advance_the_generation() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        let listed = ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) };
        let mut generation = store.generation();
        let mut changed = || {
            let next = store.generation();
            assert!(next > generation);
            generation = next;
        };
        store.replace_listing(std::slice::from_ref(&listed)).unwrap(); changed();
        store.replace_listing(&[listed]).unwrap(); changed();
        store.extend_calendar(&[day]).unwrap(); changed();
        store.set_last_day(day).unwrap(); changed();
        for won in [100, 110] {
            let price = Price::from_centi(won * 100).unwrap();
            let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
            store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap(); changed();
            assert_eq!(store.summary().unwrap().last_day, Some(day));
        }
        store.mark_refetch().unwrap(); changed();
        store.end_full_refetch().unwrap(); changed();
        let (captured, codes) = store.collection_targets().unwrap();
        assert_eq!(captured, store.generation());
        assert_eq!(codes, [code]);
    }

    #[test]
    fn deleting_daily_micro_files_and_directory_advances_generation() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let shared = dir.path().join("shared");
        let micro_dir = daily_micro_dir(&shared);
        std::fs::create_dir_all(&micro_dir).unwrap();
        let write_file = |date: i32| {
            let path = micro_dir.join(format!("{date}.parquet"));
            let config = Config::default().enable_autoload_extension(false).unwrap();
            let conn = Connection::open_in_memory_with_flags(config).unwrap();
            conn.execute_batch(
                "CREATE TABLE tmp (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);
                 INSERT INTO tmp VALUES (20261105, '300000', 100000000, 200000000, 1000, 0, 0, 1, 0);",
            )
            .unwrap();
            conn.execute("UPDATE tmp SET date = ?", params![date]).unwrap();
            let escaped = path.to_string_lossy().replace('\'', "''");
            conn.execute_batch(&format!("COPY tmp TO '{escaped}' (FORMAT PARQUET);")).unwrap();
            path
        };

        let first = write_file(20_261_105);
        let second = write_file(20_261_106);
        let g0 = store.generation();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 2);
        let g1 = store.generation();
        assert!(g1 > g0);

        std::fs::remove_file(&second).unwrap();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        let g2 = store.generation();
        assert!(g2 > g1);

        std::fs::remove_file(&first).unwrap();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        let g3 = store.generation();
        assert!(g3 > g2);
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 0);
        assert_eq!(store.generation(), g3);

        let third = write_file(20_261_106);
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        let g4 = store.generation();
        assert!(g4 > g3);

        std::fs::remove_file(&third).unwrap();
        std::fs::remove_dir(&micro_dir).unwrap();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        assert!(store.generation() > g4);
    }
}

#[cfg(test)]
mod refetch_migration_tests {
    use super::*;

    #[test]
    fn schema_five_upgrade_preserves_daily_calendar_and_unusable_history() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.extend_calendar(&[day]).unwrap();
        store.set_last_day(day).unwrap();
        store.mark_refetch().unwrap();
        store.end_full_refetch().unwrap();
        store.conn().execute_batch("DROP TABLE daily_micro; DROP TABLE daily_micro_files; DROP TABLE refetch_mismatches; DROP TABLE refetch_checks; DROP TABLE listing_history; DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 5").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.bars_from(code, day).unwrap(), [bar]);
        assert_eq!(upgraded.calendar_last_day().unwrap(), Some(day));
        assert_eq!(upgraded.summary().unwrap().unconfirmed, 1);
        assert_eq!(upgraded.backfill_queue(day).unwrap(), [code]);
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn schema_six_upgrade_adds_daily_micro_and_preserves_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.extend_calendar(&[day]).unwrap();
        store.set_last_day(day).unwrap();
        store.conn().execute_batch("DROP TABLE daily_micro; DROP TABLE daily_micro_files; DROP TABLE refetch_mismatches; DROP TABLE refetch_checks; CREATE TABLE refetch_checks (code VARCHAR PRIMARY KEY); DROP TABLE listing_history; DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 6").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.bars_from(code, day).unwrap(), [bar]);
        assert_eq!(upgraded.ingest_daily_micro(dir.path()).unwrap(), 0);
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn schema_seven_upgrade_preserves_daily_calendar_micro_and_pending_refetch_checks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.extend_calendar(&[day]).unwrap();
        store.set_last_day(day).unwrap();
        store.conn().execute_batch(
            "INSERT INTO daily_micro VALUES ('300000', 20261106, 100, 200, 50, 10, 0, 1, 0);
             DROP TABLE refetch_mismatches;
             DROP TABLE refetch_checks;
             CREATE TABLE refetch_checks (code VARCHAR PRIMARY KEY);
             INSERT INTO refetch_checks VALUES ('300000');
             UPDATE history SET refetch = true WHERE code = '300000';
             DROP TABLE listing_history;
             DROP TABLE index_daily;
             DROP TABLE minute_adjustments;
             UPDATE store_meta SET schema_version = 7",
        ).unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.bars_from(code, day).unwrap(), [bar]);
        assert_eq!(upgraded.calendar_last_day().unwrap(), Some(day));
        assert!(upgraded.has_daily_micro_for_symbol(code).unwrap());
        assert_eq!(upgraded.summary().unwrap().unconfirmed, 1);
        let queue = upgraded.refetch_queue(false).unwrap();
        assert_eq!(queue, [RefetchTarget { code, observed_day: None, base_centi: None }]);
        let summary = upgraded.refetch_summary().unwrap();
        assert_eq!(summary.pending_codes, [code]);
        assert!(summary.persistent_mismatches.is_empty());
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    fn listing_of(code: StockCode, name: &str, day: KstDate) -> ScreenerListing {
        ScreenerListing { code, name: name.into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kosdaq, listed_shares: NonZeroU64::new(1) }
    }

    fn history(store: &Store) -> Vec<(String, String, Option<i32>)> {
        let conn = store.conn();
        let mut stmt = conn.prepare("SELECT code, name, delisted_on FROM listing_history ORDER BY code").unwrap();
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap().map(Result::unwrap).collect()
    }

    #[test]
    fn schema_eight_upgrade_seeds_the_listing_history_from_the_listed_table() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let (a, b) = (StockCode::parse("300000").unwrap(), StockCode::parse("300010").unwrap());
        store.replace_listing(&[listing_of(a, "가", day), listing_of(b, "나", day)]).unwrap();
        store.conn().execute_batch("DROP TABLE listing_history; DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 8").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(history(&upgraded), [("300000".into(), "가".into(), None), ("300010".into(), "나".into(), None)]);
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn a_stock_dropped_from_the_listing_stays_in_the_history_until_it_returns() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let (first, last) = (KstDate::new(2026, 11, 5).unwrap(), KstDate::new(2026, 11, 6).unwrap());
        let (a, b) = (StockCode::parse("300000").unwrap(), StockCode::parse("300010").unwrap());
        store.replace_listing(&[listing_of(a, "가", first), listing_of(b, "나", first)]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = |day| DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code: a, bars: vec![bar(first), bar(last)] }, Write::Replace { code: b, bars: vec![bar(first)] }]).unwrap();
        store.set_last_day(last).unwrap();
        store.replace_listing(&[listing_of(a, "가", first)]).unwrap();
        let delisted_on = Some(first.days_since_epoch() as i32);
        assert_eq!(history(&store), [("300000".into(), "가".into(), None), ("300010".into(), "나".into(), delisted_on)], "빠진 날은 그 종목의 마지막 일봉 날");
        assert_eq!(store.bars_from(b, first).unwrap(), [bar(first)], "일봉도 남는다");
        store.replace_listing(&[listing_of(a, "가", first)]).unwrap();
        assert_eq!(history(&store)[1].2, delisted_on, "다시 갱신해도 처음 빠진 날을 지킨다");
        store.replace_listing(&[listing_of(a, "가", first), listing_of(b, "나2", first)]).unwrap();
        assert_eq!(history(&store)[1], ("300010".into(), "나2".into(), None), "다시 상장되면 이력이 지금 목록을 따른다");
    }
}

#[cfg(test)]
mod index_daily_tests {
    use super::*;

    #[test]
    fn schema_nine_upgrade_adds_an_empty_index_table_that_takes_closes_by_index_and_day() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        store.conn().execute_batch("DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 9").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(upgraded.index_last_day("001").unwrap(), None);
        let (d1, d2) = (KstDate::new(2026, 11, 5).unwrap(), KstDate::new(2026, 11, 6).unwrap());
        let generation = upgraded.generation();
        upgraded.write_index_days("001", &[(d1, 250_000), (d2, 251_000)]).unwrap();
        upgraded.write_index_days("001", &[(d2, 252_000)]).unwrap();
        upgraded.write_index_days("101", &[(d1, 80_000)]).unwrap();
        assert!(upgraded.generation() > generation);
        assert_eq!((upgraded.index_last_day("001").unwrap(), upgraded.index_last_day("101").unwrap()), (Some(d2), Some(d1)));
        let rows: Vec<(String, i32, u64)> = {
            let conn = upgraded.conn();
            let mut stmt = conn.prepare("SELECT index_code, day, close_centi FROM index_daily ORDER BY index_code, day").unwrap();
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(rows.iter().map(|r| r.2).collect::<Vec<_>>(), [250_000, 252_000, 80_000], "같은 날을 다시 쓰면 바꾼다");
    }
}

#[cfg(test)]
mod daily_micro_program_series_tests {
    use super::*;

    fn write_parquet(shared: &Path, date: i32, rows: &[(&str, i64, i32)]) {
        let micro_dir = daily_micro_dir(shared);
        std::fs::create_dir_all(&micro_dir).unwrap();
        let path = micro_dir.join(format!("{date}.parquet"));
        let config = Config::default().enable_autoload_extension(false).unwrap();
        let conn = Connection::open_in_memory_with_flags(config).unwrap();
        conn.execute_batch(
            "CREATE TABLE tmp (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);",
        )
        .unwrap();
        let mut appender = conn.appender("tmp").unwrap();
        for &(symbol, program_net_won, program_share_bps) in rows {
            appender.append_row(params![date, symbol, 0i64, program_net_won, program_share_bps, 0i64, 0i32, 0i32, 0i32]).unwrap();
        }
        appender.flush().unwrap();
        drop(appender);
        let escaped = path.to_string_lossy().replace('\'', "''");
        conn.execute_batch(&format!("COPY tmp TO '{escaped}' (FORMAT PARQUET);")).unwrap();
    }

    #[test]
    fn queries_ordered_rows_with_date_filters_and_missing_symbol() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let shared = dir.path().join("shared");
        write_parquet(&shared, 20_261_110, &[("005930", 300_000_000, 1_500), ("000660", -50_000_000, 500)]);
        write_parquet(&shared, 20_261_104, &[("005930", -100_000_000, 800)]);
        write_parquet(&shared, 20_261_106, &[("005930", 250_000_000, 0)]);
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 3);

        let samsung = StockCode::parse("005930").unwrap();
        let missing = StockCode::parse("035420").unwrap();
        let d04 = KstDate::new(2026, 11, 4).unwrap();
        let d06 = KstDate::new(2026, 11, 6).unwrap();
        let d10 = KstDate::new(2026, 11, 10).unwrap();

        assert!(store.has_daily_micro_for_symbol(samsung).unwrap());
        assert!(!store.has_daily_micro_for_symbol(missing).unwrap());

        let all = store.daily_micro_program_series(samsung, None, None).unwrap();
        assert_eq!(
            all,
            vec![
                DailyMicroProgramRow { date: d04, program_net_won: -100_000_000, program_share_bps: 800 },
                DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 },
                DailyMicroProgramRow { date: d10, program_net_won: 300_000_000, program_share_bps: 1_500 },
            ]
        );

        assert_eq!(
            store.daily_micro_program_series(samsung, Some(d06), None).unwrap(),
            vec![
                DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 },
                DailyMicroProgramRow { date: d10, program_net_won: 300_000_000, program_share_bps: 1_500 },
            ]
        );
        assert_eq!(
            store.daily_micro_program_series(samsung, None, Some(d06)).unwrap(),
            vec![
                DailyMicroProgramRow { date: d04, program_net_won: -100_000_000, program_share_bps: 800 },
                DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 },
            ]
        );
        assert_eq!(
            store.daily_micro_program_series(samsung, Some(d06), Some(d06)).unwrap(),
            vec![DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 }]
        );
        assert!(store.daily_micro_program_series(samsung, Some(d10), Some(d04)).unwrap().is_empty());
        assert!(store.daily_micro_program_series(missing, None, None).unwrap().is_empty());
    }
}

#[cfg(test)]
mod read_only_copy_tests {
    use super::*;

    fn filled(path: &Path) -> (Store, StockCode, DayBar) {
        let store = Store::open(path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        (store, code, bar)
    }

    #[test]
    fn bars_between_reads_only_the_inclusive_day_range_and_the_last_day_is_found_apart() {
        let dir = tempfile::tempdir().unwrap();
        let (store, code, first) = filled(&dir.path().join("between.duckdb"));
        let next = |n: i64| DayBar { day: first.day.add_days(n), ..first };
        store.write(&[Write::Extend { code, bars: vec![next(1), next(2), next(3)], reached_origin: false }]).unwrap();
        assert_eq!(store.bars_between(code, first.day.add_days(1), first.day.add_days(2)).unwrap(), [next(1), next(2)]);
        assert_eq!(store.bars_between(code, first.day.add_days(-5), first.day).unwrap(), [first]);
        assert_eq!(store.bars_from(code, first.day.add_days(2)).unwrap(), [next(2), next(3)]);
        assert_eq!(store.last_bar_day(code).unwrap(), Some(first.day.add_days(3)));
        assert_eq!(store.last_bar_day(StockCode::parse("300001").unwrap()).unwrap(), None);
    }

    #[test]
    fn a_copy_opens_read_only_while_the_operator_store_stays_open_and_refuses_writes() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("screener-copy.duckdb");
        operator.export_copy(&copy).unwrap();
        let reader = Store::open_read_only(&copy).unwrap();
        assert!(reader.is_read_only() && !operator.is_read_only());
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
        assert_eq!(reader.ingest_daily_micro(dir.path()).unwrap(), 0);
        assert!(!reader.clear_mismatches(&[code], None).unwrap());
        assert!(reader.conn().execute_batch("CREATE TABLE intruder (x INTEGER)").is_err(), "읽기 전용 연결은 쓰지 못한다");
        assert!(!dir.path().join("screener-copy.staging").exists());
    }

    #[test]
    fn a_missing_or_foreign_copy_is_refused_without_creating_or_deleting_anything() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nested").join("copy.duckdb");
        assert!(Store::open_read_only(&missing).is_err());
        assert!(!dir.path().join("nested").exists(), "없는 경로에 폴더나 파일을 만들지 않는다");
        let (operator, _, _) = filled(&dir.path().join("screener.duckdb"));
        operator.conn().execute_batch("UPDATE store_meta SET schema_version = 1").unwrap();
        let copy = dir.path().join("old.duckdb");
        operator.export_copy(&copy).unwrap();
        assert!(Store::open_read_only(&copy).is_err());
        assert!(copy.is_file(), "판이 다른 사본도 지우지 않는다");
    }

    #[test]
    fn reopening_a_replaced_copy_moves_the_generation_and_shows_the_new_rows() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("copy.duckdb");
        operator.export_copy(&copy).unwrap();
        let reader = Store::open_read_only(&copy).unwrap();
        let before = reader.generation();
        let next_day = KstDate::new(2026, 11, 9).unwrap();
        let later = DayBar { day: next_day, ..bar };
        operator.write(&[Write::Replace { code, bars: vec![bar, later] }]).unwrap();
        operator.export_copy(&copy).unwrap();
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar], "다시 열기 전에는 옛 사본을 본다");
        reader.reopen_read_only(&copy).unwrap();
        assert!(reader.generation() > before);
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar, later]);
    }

    #[test]
    fn screener_store_applies_duckdb_thread_limit_across_open_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open_with_threads(&path, 2).unwrap();
        let rw_threads: i64 = store.conn().query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(rw_threads, 2);
        assert_eq!(store.duckdb_threads(), 2);

        let copy = dir.path().join("copy.duckdb");
        store.export_copy(&copy).unwrap();
        let reader = Store::open_read_only_with_threads(&copy, 3).unwrap();
        let ro_threads: i64 = reader.conn().query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(ro_threads, 3);
        reader.reopen_read_only(&copy).unwrap();
        let reopened_threads: i64 = reader.conn().query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(reopened_threads, 3);
    }

    #[test]
    fn previous_schema_version_copy_opens_read_only_and_loads_edition() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        operator.set_last_day(bar.day).unwrap();
        operator.conn().execute_batch(&format!("DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = {PREVIOUS_READ_ONLY_SCHEMA_VERSION}")).unwrap();
        let copy = dir.path().join("prev-copy.duckdb");
        operator.export_copy(&copy).unwrap();

        let reader = Store::open_read_only(&copy).unwrap();
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
        let edition = crate::screener::memory::Edition::load(&reader).unwrap();
        assert_eq!(edition.last_day(), Some(bar.day));

        operator.conn().execute_batch(&format!("UPDATE store_meta SET schema_version = {}", PREVIOUS_READ_ONLY_SCHEMA_VERSION - 1)).unwrap();
        let too_old = dir.path().join("older-copy.duckdb");
        operator.export_copy(&too_old).unwrap();
        assert!(Store::open_read_only(&too_old).is_err());
    }

    #[test]
    fn pending_read_only_store_becomes_configured_when_copy_arrives() {
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("later-copy.duckdb");
        let reader = Store::pending_read_only(copy.clone(), 2);
        assert!(reader.is_read_only());
        assert!(!reader.is_configured());
        assert!(reader.summary().is_err());
        assert!(!copy.exists());

        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        operator.export_copy(&copy).unwrap();
        let before = reader.generation();
        reader.reopen_read_only(&copy).unwrap();
        assert!(reader.is_configured());
        assert!(reader.generation() > before);
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
    }

    #[test]
    fn complete_clean_codes_excludes_incomplete_refetch_mismatch_and_full_refetch() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("clean.duckdb")).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let price = Price::from_centi(10_000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(1) };

        let clean = StockCode::parse("005930").unwrap();
        let incomplete = StockCode::parse("000660").unwrap();
        let needs_refetch = StockCode::parse("035420").unwrap();
        let mismatched = StockCode::parse("051910").unwrap();

        store
            .write(&[
                Write::Replace { code: clean, bars: vec![bar] },
                Write::Extend { code: incomplete, bars: vec![bar], reached_origin: false },
                Write::Replace { code: needs_refetch, bars: vec![bar] },
                Write::Replace { code: mismatched, bars: vec![bar] },
            ])
            .unwrap();
        store
            .require_refetch(&[RefetchRequest { code: needs_refetch, observed_day: Some(day), base_centi: Some(10_000) }], None)
            .unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO refetch_mismatches VALUES (?, ?, 20000, 10000, 1, 1)",
                params![mismatched.as_str(), date_value(day)],
            )
            .unwrap();

        let expected: HashSet<StockCode> = [clean].into_iter().collect();
        assert_eq!(store.complete_clean_codes().unwrap(), expected);

        let copy = dir.path().join("clean-copy.duckdb");
        store.export_copy(&copy).unwrap();
        let reader = Store::open_read_only(&copy).unwrap();
        assert_eq!(reader.complete_clean_codes().unwrap(), expected);

        store.conn().execute("UPDATE store_meta SET full_refetch = true", []).unwrap();
        assert!(store.complete_clean_codes().unwrap().is_empty());
    }

    #[test]
    fn opening_a_newer_schema_version_returns_an_error_and_preserves_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let (store, code, bar) = filled(&path);
        store.conn().execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION + 1]).unwrap();
        drop(store);

        let err = Store::open(&path).err().expect("자기보다 새 스키마 판은 오류로 멈춰야 한다");
        assert!(!err.0.is_empty());
        assert!(path.is_file());

        let conn = connect(&path, 1).unwrap();
        assert_eq!(stored_version(&conn).unwrap(), Some(SCHEMA_VERSION + 1));
        let count: i64 = conn.query_row("SELECT count(*) FROM daily WHERE code = ?", params![code.as_str()], |row| row.get(0)).unwrap();
        assert_eq!(count, 1, "새 판 저장소의 일봉 데이터는 지우지 않는다: {:?}", bar.day);
    }

    #[test]
    fn opening_an_old_unmigratable_schema_version_renames_the_old_file_and_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let (store, code, _bar) = filled(&path);
        store.conn().execute("UPDATE store_meta SET schema_version = 3", []).unwrap();
        drop(store);

        let wal = path.with_extension(wal_extension(&path));
        std::fs::write(&wal, b"old-wal-marker").unwrap();

        let reopened = Store::open(&path).unwrap();
        assert!(reopened.bars_from(code, KstDate::new(2026, 11, 6).unwrap()).unwrap().is_empty());

        let entries: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        let backup = entries.iter().find(|name| name.starts_with("screener.duckdb.old-v3") && !name.ends_with(".wal")).expect("옛 판 파일을 이름 바꿔 남겨야 한다");
        let backup_wal = format!("{backup}.wal");
        assert!(entries.contains(&backup_wal), "함께 있던 WAL 파일도 이름 바꿔 남겨야 한다: {entries:?}");
        assert_eq!(std::fs::read(dir.path().join(&backup_wal)).unwrap(), b"old-wal-marker");
    }

    #[test]
    fn export_copy_syncs_staging_before_rename_and_folder_after_rename() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, _code, _bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("copy.duckdb");
        std::fs::write(&copy, b"previous-copy").unwrap();

        let events = std::cell::RefCell::new(Vec::new());
        operator
            .export_copy_with(
                &copy,
                |staging| {
                    assert!(staging.ends_with("copy.staging"));
                    assert!(staging.is_file());
                    assert_eq!(std::fs::read(&copy).unwrap(), b"previous-copy", "rename 전에 staging을 sync해야 한다");
                    events.borrow_mut().push("sync_file".to_owned());
                    Ok(())
                },
                |folder| {
                    assert_eq!(folder, dir.path());
                    assert!(!dir.path().join("copy.staging").exists(), "rename 뒤에 폴더를 sync해야 한다");
                    events.borrow_mut().push("sync_dir".to_owned());
                    Ok(())
                },
            )
            .unwrap();
        assert_eq!(events.into_inner(), ["sync_file", "sync_dir"]);
    }

    #[test]
    fn an_edition_read_that_overlaps_an_export_leaves_no_wal_on_the_copy() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, _code, _bar) = filled(&dir.path().join("screener.duckdb"));
        let staging = dir.path().join("copy.staging");
        let wal = staging.with_extension(wal_extension(&staging));
        let (generation, mut reader) = operator.reader_at_generation().unwrap();

        let exporter = operator.open_conn().unwrap();
        exporter.execute_batch(&format!("ATTACH '{}' AS screener_copy; COPY FROM DATABASE screener TO screener_copy;", staging.display())).unwrap();
        let reading = reader.transaction().unwrap();
        crate::screener::memory::Edition::read(generation, &reading).unwrap();
        exporter.execute_batch("DETACH screener_copy").unwrap();

        assert!(staging.is_file());
        assert!(!wal.exists(), "읽는 쪽이 사본을 붙잡으면 WAL이 남아 내보내기가 실패한다");
        drop(reading);
    }

    #[test]
    fn export_copy_aborts_before_rename_when_staging_sync_fails() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, _code, _bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("copy.duckdb");
        std::fs::write(&copy, b"previous-copy").unwrap();

        let result = operator.export_copy_with(
            &copy,
            |_| Err(std::io::Error::other("injected sync failure")),
            |_| panic!("staging sync 실패 뒤에는 폴더 sync를 부르지 않아야 한다"),
        );
        assert!(result.is_err());
        assert_eq!(std::fs::read(&copy).unwrap(), b"previous-copy");
    }

    #[test]
    fn finalize_staged_copy_refuses_rename_when_staging_wal_remains() {
        let dir = tempfile::tempdir().unwrap();
        let staging = dir.path().join("copy.staging");
        let wal = staging.with_extension(wal_extension(&staging));
        let target = dir.path().join("copy.duckdb");
        std::fs::write(&staging, b"new-staging").unwrap();
        std::fs::write(&wal, b"leftover-wal").unwrap();
        std::fs::write(&target, b"previous-copy").unwrap();

        let err = finalize_staged_copy(
            &staging,
            &wal,
            &target,
            |_| panic!("WAL이 남아 있으면 staging sync로 넘어가지 않아야 한다"),
            |_| panic!("WAL이 남아 있으면 폴더 sync로 넘어가지 않아야 한다"),
        )
        .unwrap_err();
        assert!(!err.0.is_empty());
        assert_eq!(std::fs::read(&target).unwrap(), b"previous-copy");
        assert!(staging.is_file());
        assert!(wal.is_file());
    }

    fn seed_large_store(path: &Path, stocks: usize, days: usize) -> (Store, Vec<StockCode>, KstDate) {
        let store = Store::open_with_threads(path, 2).unwrap();
        let base_day = KstDate::new(2024, 1, 2).unwrap();
        let trading_days: Vec<KstDate> = (0..days).map(|i| base_day.add_days(i as i64)).collect();
        let latest_day = *trading_days.last().unwrap();
        let mut codes = Vec::with_capacity(stocks);
        let mut listing = Vec::with_capacity(stocks);
        for i in 0..stocks {
            let code = StockCode::parse(&format!("{:06}", 100_000 + i)).unwrap();
            codes.push(code);
            listing.push(ScreenerListing {
                code,
                name: format!("종목{i}"),
                listed_on: Some(base_day),
                excludable_as: if i < 30 { vec![ExcludeKind::Etf] } else { vec![] },
                market: Market::Kospi,
                listed_shares: NonZeroU64::new(1_000_000),
            });
        }
        store.replace_listing(&listing).unwrap();
        store.extend_calendar(&trading_days).unwrap();
        let mut conn = store.open_conn().unwrap();
        let tx = conn.transaction().unwrap();
        {
            let mut appender = tx.appender("daily").unwrap();
            for code in &codes {
                for (d_idx, day) in trading_days.iter().enumerate() {
                    let c = 10_000 + (d_idx as u64 * 10);
                    appender.append_row(params![code.as_str(), date_value(*day), c, c + 100, c - 100, c, 10_000_u64, 100_u64]).unwrap();
                }
            }
            appender.flush().unwrap();
        }
        tx.commit().unwrap();
        drop(conn);
        store.set_last_day(latest_day).unwrap();
        (store, codes, latest_day)
    }

    #[test]
    #[ignore]
    fn measure_read_only_concurrent_readers() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let (writer, codes, latest_day) = seed_large_store(&db, 500, 200);
        writer.export_copy(&copy).unwrap();
        let reader = std::sync::Arc::new(Store::open_read_only_with_threads(&copy, 2).unwrap());

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let holder_store = std::sync::Arc::clone(&reader);
        let holder = std::thread::spawn(move || {
            let _conn = holder_store.read_conn().unwrap();
            entered_tx.send(()).unwrap();
            let _ = done_rx.recv_timeout(std::time::Duration::from_millis(250));
        });
        entered_rx.recv().unwrap();
        let waiter_store = std::sync::Arc::clone(&reader);
        let probe = std::thread::spawn(move || {
            let _ = waiter_store.listed_meta().unwrap();
            let _ = done_tx.send(());
        });
        let waiter_start = std::time::Instant::now();
        holder.join().unwrap();
        let overlap_ok = waiter_start.elapsed() < std::time::Duration::from_millis(200);
        probe.join().unwrap();

        let from = latest_day.add_days(-60);
        let subset: Vec<StockCode> = codes[..20].to_vec();
        let t0 = std::time::Instant::now();
        let mut workers = Vec::new();
        for w in 0..4 {
            let store = std::sync::Arc::clone(&reader);
            let sub = subset.clone();
            workers.push(std::thread::spawn(move || {
                for i in 0..10 {
                    let _ = store.bars_between(sub[(w * 5 + i) % sub.len()], from, latest_day).unwrap();
                    let _ = store.listed_meta().unwrap();
                    let _ = store.recent_closes(&sub[..10], 60).unwrap();
                    let _ = store.generation();
                }
            }));
        }
        for w in workers {
            w.join().unwrap();
        }
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        println!("screener_read_concurrency: overlap_ok={overlap_ok} workers_4x10_ms={elapsed_ms:.2}");
    }

    #[test]
    #[ignore]
    fn measure_recent_closes_scan() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let (writer, codes, _) = seed_large_store(&db, 2000, 500);
        writer.export_copy(&copy).unwrap();
        let reader = Store::open_read_only_with_threads(&copy, 2).unwrap();

        let etf_codes: Vec<StockCode> = codes[..30].to_vec();
        let stock_codes: Vec<StockCode> = codes[30..1530].to_vec();

        let t0 = std::time::Instant::now();
        let mut etf_rows = 0usize;
        for _ in 0..5 {
            let res = reader.recent_closes(&etf_codes, 120).unwrap();
            etf_rows += res.closes.values().map(Vec::len).sum::<usize>();
        }
        let etf_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t1 = std::time::Instant::now();
        let dated = reader.recent_dated_closes(&stock_codes, 220).unwrap();
        let dated_ms = t1.elapsed().as_secs_f64() * 1000.0;
        let dated_rows: usize = dated.closes.values().map(Vec::len).sum();

        println!("screener_recent_closes: etf_30x5_ms={etf_ms:.2} etf_rows={etf_rows} dated_1500x1_ms={dated_ms:.2} dated_rows={dated_rows}");
    }

    #[test]
    fn read_only_concurrent_readers_do_not_block_each_other_or_generation() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let (writer, code, bar) = filled(&db);
        writer.export_copy(&copy).unwrap();
        let reader = std::sync::Arc::new(Store::open_read_only_with_threads(&copy, 2).unwrap());

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let holder_store = std::sync::Arc::clone(&reader);
        let holder = std::thread::spawn(move || {
            let conn = holder_store.read_conn().unwrap();
            let count: i64 = conn.query_row("SELECT count(*) FROM daily", [], |row| row.get(0)).unwrap();
            assert_eq!(count, 1);
            entered_tx.send(()).unwrap();
            done_rx.recv_timeout(std::time::Duration::from_secs(2)).expect("다른 읽기 스레드가 막히지 않아야 한다");
        });
        entered_rx.recv().unwrap();
        let initial_gen = reader.generation();
        assert_eq!(reader.listed_meta().unwrap().len(), 1);
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
        assert_eq!(reader.generation(), initial_gen);
        done_tx.send(()).unwrap();
        holder.join().unwrap();
    }

    #[test]
    fn recent_closes_and_dated_closes_filter_by_codes_and_preserve_suspended_history() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let base = KstDate::new(2026, 10, 1).unwrap();
        let days: Vec<KstDate> = (0..10).map(|i| base.add_days(i)).collect();
        let latest = days[9];
        let liquid = StockCode::parse("100001").unwrap();
        let gapped = StockCode::parse("100002").unwrap();
        let stale = StockCode::parse("100003").unwrap();
        let unrequested = StockCode::parse("100004").unwrap();
        let make_bar = |day: KstDate, won: u64| {
            let price = Price::from_centi(won * 100).unwrap();
            DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(100)).unwrap(), traded: MillionWon(1) }
        };
        store.write(&[
            Write::Replace {
                code: liquid,
                bars: days.iter().enumerate().map(|(i, d)| make_bar(*d, 100 + i as u64)).collect(),
            },
            Write::Replace {
                code: gapped,
                bars: vec![make_bar(days[0], 200), make_bar(days[1], 201), make_bar(days[2], 202), make_bar(days[9], 209)],
            },
            Write::Replace {
                code: stale,
                bars: vec![make_bar(days[5], 305), make_bar(days[6], 306)],
            },
            Write::Replace {
                code: unrequested,
                bars: days.iter().map(|d| make_bar(*d, 400)).collect(),
            },
        ]).unwrap();
        store.set_last_day(latest).unwrap();

        let requested = [liquid, gapped, stale, gapped];
        let closes = store.recent_closes(&requested, 3).unwrap();
        assert_eq!(closes.latest_day, Some(latest));
        assert_eq!(closes.closes.keys().collect::<HashSet<_>>(), HashSet::from([&liquid, &gapped]));
        assert_eq!(
            closes.closes[&liquid].iter().map(|p| p.centi()).collect::<Vec<_>>(),
            vec![10900, 10800, 10700]
        );
        assert_eq!(
            closes.closes[&gapped].iter().map(|p| p.centi()).collect::<Vec<_>>(),
            vec![20900, 20200, 20100]
        );

        let dated = store.recent_dated_closes(&requested, 3).unwrap();
        assert_eq!(dated.latest_day, Some(latest));
        assert_eq!(dated.closes.keys().collect::<HashSet<_>>(), HashSet::from([&liquid, &gapped, &stale]));
        assert_eq!(
            dated.closes[&gapped],
            vec![
                (days[9], Price::from_centi(20900).unwrap()),
                (days[2], Price::from_centi(20200).unwrap()),
                (days[1], Price::from_centi(20100).unwrap()),
            ]
        );
        assert_eq!(
            dated.closes[&stale],
            vec![
                (days[6], Price::from_centi(30600).unwrap()),
                (days[5], Price::from_centi(30500).unwrap()),
            ]
        );
        assert_eq!(store.average_traded(&requested, 3).unwrap().keys().collect::<HashSet<_>>(), HashSet::from([&liquid, &gapped]));
        assert!(store.average_traded(&[], 3).unwrap().is_empty());
        assert!(store.recent_closes(&requested, 0).unwrap().closes.is_empty());
        assert!(store.recent_dated_closes(&[], 3).unwrap().closes.is_empty());
    }
}
