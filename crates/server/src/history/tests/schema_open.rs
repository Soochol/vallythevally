use std::os::unix::fs::PermissionsExt;
use std::time::Instant;

use domain::{Feed, Venue};
use sqlx::Row;

use super::super::open::InitBarrier;
use super::super::schema::{PAGE_SIZE, SCHEMA_VERSION, VENUE_NONE};
use super::super::{
    BasisPoints, CreditDay, DataKind, FillBound, ForeignHoldingDay, HistoryError, HistoryReader, HistoryWriter,
    MinuteVenue, Series, SeriesRead,
};
use super::{code, d, open_temp_writer, sample_minute_day};

#[tokio::test]
async fn f1_foreign_and_credit_are_independent_with_venue_nine_check() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let samsung = code("005930");
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);

    let credit_rows = vec![
        CreditDay { day: day1, balance_rate: BasisPoints::new(125).unwrap() },
        CreditDay { day: day2, balance_rate: BasisPoints::new(150).unwrap() },
    ];
    writer
        .put_credit_days_and_extend(
            samsung,
            &credit_rows,
            FillBound { filled_from: day1, earliest: Some(day1) },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Credit, day2).await.unwrap();

    assert_eq!(
        reader.credit_days(samsung, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: credit_rows.clone() }
    );
    assert_eq!(reader.foreign_days(samsung, day1, day2).await.unwrap(), SeriesRead::CurrentPath);
    assert_eq!(reader.seals().await.unwrap().get(&DataKind::ForeignHolding), None);

    let foreign_rows = vec![
        ForeignHoldingDay { day: day1, shares: 500_000, weight: BasisPoints::new(5_120).unwrap() },
        ForeignHoldingDay { day: day2, shares: 510_000, weight: BasisPoints::new(5_200).unwrap() },
    ];
    writer
        .put_foreign_days_and_extend(
            samsung,
            &foreign_rows,
            FillBound { filled_from: day1, earliest: None },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::ForeignHolding, day2).await.unwrap();

    let updated_credit = vec![CreditDay { day: day1, balance_rate: BasisPoints::new(300).unwrap() }];
    writer.put_credit_days(samsung, &updated_credit).await.unwrap();
    assert_eq!(
        reader.foreign_days(samsung, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: foreign_rows.clone() }
    );

    let updated_foreign = vec![ForeignHoldingDay {
        day: day1,
        shares: 600_000,
        weight: BasisPoints::new(6_000).unwrap(),
    }];
    writer.put_foreign_days(samsung, &updated_foreign).await.unwrap();
    let credit_after = reader.credit_days(samsung, day1, day2).await.unwrap();
    assert_eq!(
        credit_after,
        SeriesRead::History {
            from: day1,
            through: day2,
            rows: vec![
                CreditDay { day: day1, balance_rate: BasisPoints::new(300).unwrap() },
                CreditDay { day: day2, balance_rate: BasisPoints::new(150).unwrap() },
            ],
        }
    );

    let fp_venues: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT kind, venue FROM fill_progress WHERE symbol = ? AND kind IN (4, 5) ORDER BY kind ASC",
    )
    .bind("005930")
    .fetch_all(&writer.write)
    .await
    .unwrap();
    assert_eq!(fp_venues, vec![(4, VENUE_NONE), (5, VENUE_NONE)]);

    for (kind, venue) in [(4, 0), (5, 2), (0, 9), (1, 9), (2, 3), (3, 9)] {
        let err = sqlx::query(
            "INSERT INTO fill_progress (kind, symbol, venue, filled_from, earliest) VALUES (?, '005930', ?, 20261105, NULL)",
        )
        .bind(kind)
        .bind(venue)
        .execute(&writer.write)
        .await;
        assert!(err.is_err(), "expected CHECK failure for kind={kind} venue={venue}");
    }
}

#[tokio::test]
async fn f5_atomic_init_lock_conflict_dir_permission_and_stale_temp_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("history.db");

    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let (proceed_tx, proceed_rx) = tokio::sync::oneshot::channel();
    let path_for_writer = path.clone();
    let init_task = tokio::spawn(async move {
        HistoryWriter::open_with_init_hook(&path_for_writer, InitBarrier { ready_tx, proceed_rx }).await
    });

    ready_rx.await.unwrap();
    assert!(HistoryReader::open(&path).await.unwrap().is_none());
    proceed_tx.send(()).unwrap();
    let writer = init_task.await.unwrap().unwrap();
    assert!(HistoryReader::open(&path).await.unwrap().is_some());

    let started = Instant::now();
    for _ in 0..10 {
        match HistoryWriter::open(&path).await {
            Err(HistoryError::WriterAlreadyRunning { pid, .. }) => {
                assert_eq!(pid, Some(std::process::id()));
            }
            Ok(_) => panic!("expected WriterAlreadyRunning"),
            Err(other) => panic!("unexpected error: {other}"),
        }
    }
    assert!(started.elapsed().as_secs() < 2);
    drop(writer);

    let stale_main = dir.path().join("history.db.init-99999-1.tmp");
    let stale_wal = dir.path().join("history.db.init-99999-1.tmp-wal");
    let stale_shm = dir.path().join("history.db.init-99999-1.tmp-shm");
    std::fs::write(&stale_main, b"stale").unwrap();
    std::fs::write(&stale_wal, b"stale").unwrap();
    std::fs::write(&stale_shm, b"stale").unwrap();
    let writer2 = HistoryWriter::open(&path).await.unwrap();
    assert!(!stale_main.exists());
    assert!(!stale_wal.exists());
    assert!(!stale_shm.exists());
    drop(writer2);

    let ro_dir = dir.path().join("readonly");
    std::fs::create_dir(&ro_dir).unwrap();
    let ro_db = ro_dir.join("history.db");
    let w = HistoryWriter::open(&ro_db).await.unwrap();
    drop(w);
    std::fs::set_permissions(&ro_dir, std::fs::Permissions::from_mode(0o555)).unwrap();

    let reader_res = HistoryReader::open(&ro_db).await;
    let writer_res = HistoryWriter::open(&ro_dir.join("other.db")).await;
    std::fs::set_permissions(&ro_dir, std::fs::Permissions::from_mode(0o755)).unwrap();

    assert!(matches!(reader_res, Err(HistoryError::DirectoryNotWritable(_))));
    assert!(matches!(writer_res, Err(HistoryError::DirectoryNotWritable(_))));
}

#[tokio::test]
async fn f10_schema_validation_bars_mismatch_and_no_ddl_on_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("history.db");
    let writer = HistoryWriter::open(&path).await.unwrap();

    let feed = Feed::Stock(code("005930"), Venue::Krx);
    let day = d(2026, 11, 6);
    writer
        .put_minute_days_and_extend(
            feed,
            &[sample_minute_day(day, 7_000_000)],
            FillBound { filled_from: day, earliest: None },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, day).await.unwrap();

    let cookie_before: i64 = sqlx::query_scalar("PRAGMA schema_version")
        .fetch_one(&writer.write)
        .await
        .unwrap();
    drop(writer);

    let reopened = HistoryWriter::open(&path).await.unwrap();
    let cookie_after: i64 = sqlx::query_scalar("PRAGMA schema_version")
        .fetch_one(&reopened.write)
        .await
        .unwrap();
    assert_eq!(cookie_before, cookie_after);

    sqlx::query("UPDATE minute_days SET bars = 999 WHERE symbol = '005930'")
        .execute(&reopened.write)
        .await
        .unwrap();
    assert!(matches!(
        reopened.reader().minute_days_newest_first(feed, day, 5).await,
        Err(HistoryError::Corrupt(_))
    ));
    assert!(matches!(
        reopened.reader().minute_day_all(MinuteVenue::Krx, day).await,
        Err(HistoryError::Corrupt(_))
    ));
    drop(reopened);

    let bad_version = dir.path().join("bad-version.db");
    let w = HistoryWriter::open(&bad_version).await.unwrap();
    sqlx::query("UPDATE store_meta SET schema_version = 99").execute(&w.write).await.unwrap();
    drop(w);
    assert!(matches!(
        HistoryReader::open(&bad_version).await,
        Err(HistoryError::UnsupportedSchemaVersion { found: 99, expected: SCHEMA_VERSION })
    ));

    let missing_table = dir.path().join("missing-table.db");
    let w = HistoryWriter::open(&missing_table).await.unwrap();
    sqlx::query("DROP TABLE credit_days").execute(&w.write).await.unwrap();
    drop(w);
    assert!(matches!(HistoryReader::open(&missing_table).await, Err(HistoryError::Corrupt(_))));
    assert!(matches!(HistoryWriter::open(&missing_table).await, Err(HistoryError::Corrupt(_))));

    let wrong_col = dir.path().join("wrong-col.db");
    let w = HistoryWriter::open(&wrong_col).await.unwrap();
    sqlx::query("DROP TABLE credit_days").execute(&w.write).await.unwrap();
    sqlx::query("CREATE TABLE credit_days (symbol TEXT NOT NULL, day INTEGER NOT NULL, wrong_col INTEGER NOT NULL, PRIMARY KEY (symbol, day)) WITHOUT ROWID")
        .execute(&w.write)
        .await
        .unwrap();
    drop(w);
    assert!(matches!(HistoryReader::open(&wrong_col).await, Err(HistoryError::Corrupt(_))));

    let missing_idx = dir.path().join("missing-idx.db");
    let w = HistoryWriter::open(&missing_idx).await.unwrap();
    sqlx::query("DROP INDEX adjustment_events_pending").execute(&w.write).await.unwrap();
    drop(w);
    assert!(matches!(HistoryReader::open(&missing_idx).await, Err(HistoryError::Corrupt(_))));

    let two_meta = dir.path().join("two-meta.db");
    let w = HistoryWriter::open(&two_meta).await.unwrap();
    sqlx::query("DROP TABLE store_meta").execute(&w.write).await.unwrap();
    sqlx::query("CREATE TABLE store_meta (id INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL)")
        .execute(&w.write)
        .await
        .unwrap();
    sqlx::query("INSERT INTO store_meta (id, schema_version) VALUES (1, 1), (2, 1)")
        .execute(&w.write)
        .await
        .unwrap();
    drop(w);
    assert!(matches!(HistoryReader::open(&two_meta).await, Err(HistoryError::Corrupt(_))));
}

#[test]
fn f12_public_surface_hides_internal_modules_ddl_and_codec() {
    let mod_src = include_str!("../mod.rs");
    assert!(!mod_src.contains("pub mod "), "mod.rs must not expose submodules");
    for forbidden in [
        "SCHEMA_VERSION",
        "PAGE_SIZE",
        "SCHEMA_STATEMENTS",
        "day_to_int",
        "int_to_day",
        "encode_minute_day",
        "decode_minute_day",
        "MinuteDecoder",
        "BUNDLE_VERSION",
        "MINUTES_PER_DAY",
    ] {
        assert!(!mod_src.contains(forbidden), "mod.rs must not export {forbidden}");
    }

    let types_src = include_str!("../types.rs");
    for forbidden in ["pub const fn as_i64", "pub fn as_i64", "pub const fn from_i64", "pub fn from_i64"] {
        assert!(!types_src.contains(forbidden), "types.rs must not expose {forbidden}");
    }

    let series = Series::ForeignHolding(code("005930"));
    assert_eq!(series.kind(), DataKind::ForeignHolding);
}

#[tokio::test]
async fn page_size_is_16384_and_queries_use_pk_and_index_seek() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let page_size: i64 = sqlx::query_scalar("PRAGMA page_size").fetch_one(&writer.write).await.unwrap();
    let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode").fetch_one(&writer.write).await.unwrap();
    assert_eq!(page_size, i64::from(PAGE_SIZE));
    assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

    let range_plan: Vec<String> = sqlx::query(
        "EXPLAIN QUERY PLAN
         SELECT day, bars, body
         FROM minute_days
         WHERE symbol = '005930' AND venue = 0 AND day >= 20261101 AND day <= 20261110
         ORDER BY day DESC
         LIMIT 50",
    )
    .fetch_all(&writer.read.pool)
    .await
    .unwrap()
    .into_iter()
    .map(|row| row.get::<String, _>("detail"))
    .collect();
    assert!(
        range_plan.iter().any(|line| line.contains("SEARCH minute_days USING PRIMARY KEY")),
        "unexpected range query plan: {range_plan:?}"
    );

    let all_plan: Vec<String> = sqlx::query(
        "EXPLAIN QUERY PLAN
         SELECT m.symbol, m.bars, m.body
         FROM minute_days m
         INNER JOIN fill_progress fp
           ON fp.kind = 0 AND fp.symbol = m.symbol AND fp.venue = m.venue
         WHERE m.venue = 0
           AND m.day = 20261106
           AND fp.filled_from <= 20261106
           AND NOT EXISTS (
             SELECT 1 FROM adjustment_events ae
             WHERE ae.symbol = m.symbol AND ae.rebuilt_on IS NULL
           )
         ORDER BY m.symbol ASC",
    )
    .fetch_all(&writer.read.pool)
    .await
    .unwrap()
    .into_iter()
    .map(|row| row.get::<String, _>("detail"))
    .collect();
    assert!(
        all_plan.iter().any(|line| line.contains("idx_minute_days_venue_day")),
        "unexpected all-symbols query plan: {all_plan:?}"
    );
    assert!(
        all_plan.iter().any(|line| line.contains("SEARCH fp USING PRIMARY KEY")),
        "expected fill_progress PK seek in plan: {all_plan:?}"
    );
    assert!(
        all_plan.iter().any(|line| line.contains("SEARCH ae USING")),
        "expected adjustment_events seek in plan: {all_plan:?}"
    );

    let pending_plan: Vec<String> = sqlx::query(
        "EXPLAIN QUERY PLAN
         SELECT symbol, day, ratio_num, ratio_den, found_on
         FROM adjustment_events
         WHERE rebuilt_on IS NULL
         ORDER BY symbol ASC, day ASC",
    )
    .fetch_all(&writer.read.pool)
    .await
    .unwrap()
    .into_iter()
    .map(|row| row.get::<String, _>("detail"))
    .collect();
    assert!(
        pending_plan.iter().any(|line| line.contains("adjustment_events_pending")),
        "expected pending partial index in pending_adjustments plan: {pending_plan:?}"
    );
}

#[tokio::test]
async fn f16_validate_schema_rejects_corrupt_store_meta_columns_and_table_impostor_views() {
    let dir = tempfile::tempdir().unwrap();

    let bad_meta_col = dir.path().join("bad-meta-col.db");
    let w = HistoryWriter::open(&bad_meta_col).await.unwrap();
    sqlx::query("DROP TABLE store_meta").execute(&w.write).await.unwrap();
    sqlx::query("CREATE TABLE store_meta (id INTEGER PRIMARY KEY, ver INTEGER NOT NULL)")
        .execute(&w.write)
        .await
        .unwrap();
    sqlx::query("INSERT INTO store_meta (id, ver) VALUES (1, 1)")
        .execute(&w.write)
        .await
        .unwrap();
    drop(w);
    assert!(matches!(HistoryReader::open(&bad_meta_col).await, Err(HistoryError::Corrupt(_))));
    assert!(matches!(HistoryWriter::open(&bad_meta_col).await, Err(HistoryError::Corrupt(_))));

    let view_impostor = dir.path().join("view-impostor.db");
    let w = HistoryWriter::open(&view_impostor).await.unwrap();
    sqlx::query("DROP TABLE credit_days").execute(&w.write).await.unwrap();
    sqlx::query("CREATE VIEW credit_days AS SELECT '005930' AS symbol, 20261106 AS day, 100 AS balance_bp")
        .execute(&w.write)
        .await
        .unwrap();
    drop(w);
    assert!(matches!(HistoryReader::open(&view_impostor).await, Err(HistoryError::Corrupt(_))));
    assert!(matches!(HistoryWriter::open(&view_impostor).await, Err(HistoryError::Corrupt(_))));
}

#[tokio::test]
async fn v1_database_migrates_to_v2_and_unsealed_floors_prune_atomically_on_seal() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v1-history.db");

    let w = HistoryWriter::open(&path).await.unwrap();
    sqlx::query("DROP TABLE unsealed_floors").execute(&w.write).await.unwrap();
    sqlx::query("UPDATE store_meta SET schema_version = 1").execute(&w.write).await.unwrap();
    drop(w);

    let reader_v1 = HistoryReader::open(&path).await.unwrap().unwrap();
    assert!(reader_v1.unsealed_floors().await.unwrap().is_empty());
    drop(reader_v1);

    let migrated = HistoryWriter::open(&path).await.unwrap();
    let version: i64 = sqlx::query_scalar("SELECT schema_version FROM store_meta")
        .fetch_one(&migrated.write)
        .await
        .unwrap();
    assert_eq!(version, SCHEMA_VERSION);

    let d1 = d(2026, 11, 5);
    let d2 = d(2026, 11, 6);
    migrated
        .record_unsealed_floors(&[(DataKind::Credit, d2), (DataKind::Daily, d1)])
        .await
        .unwrap();
    migrated
        .record_unsealed_floors(&[(DataKind::Credit, d1)])
        .await
        .unwrap();
    assert_eq!(
        migrated.reader().unsealed_floors().await.unwrap(),
        std::collections::BTreeMap::from([(DataKind::Daily, d1), (DataKind::Credit, d1)])
    );

    migrated.advance_seal(DataKind::Daily, d1).await.unwrap();
    assert_eq!(
        migrated.reader().unsealed_floors().await.unwrap(),
        std::collections::BTreeMap::from([(DataKind::Credit, d1)])
    );

    migrated
        .record_unsealed_floors(&[(DataKind::Daily, d1)])
        .await
        .unwrap();
    assert_eq!(
        migrated.reader().unsealed_floors().await.unwrap(),
        std::collections::BTreeMap::from([(DataKind::Credit, d1)])
    );
    drop(migrated);

    let reopened = HistoryReader::open(&path).await.unwrap().unwrap();
    assert_eq!(
        reopened.unsealed_floors().await.unwrap(),
        std::collections::BTreeMap::from([(DataKind::Credit, d1)])
    );
}

#[tokio::test]
async fn a_newer_schema_is_unsupported_even_when_its_tables_changed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("newer.db");
    let w = HistoryWriter::open(&path).await.unwrap();
    for statement in [
        "ALTER TABLE daily_bars ADD COLUMN extra INTEGER",
        "ALTER TABLE store_meta ADD COLUMN extra INTEGER",
        "DROP TABLE credit_days",
        "UPDATE store_meta SET schema_version = 3",
    ] {
        sqlx::query(statement).execute(&w.write).await.unwrap();
    }
    drop(w);
    let expected = |result: Result<(), HistoryError>| {
        assert!(matches!(result, Err(HistoryError::UnsupportedSchemaVersion { found: 3, expected: SCHEMA_VERSION })), "{result:?}");
    };
    expected(HistoryReader::open(&path).await.map(drop));
    expected(HistoryWriter::open(&path).await.map(drop));
}

#[tokio::test]
async fn a_schema_version_that_is_not_an_integer_is_corrupt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("text-version.db");
    let w = HistoryWriter::open(&path).await.unwrap();
    sqlx::query("UPDATE store_meta SET schema_version = 'two'").execute(&w.write).await.unwrap();
    drop(w);
    let reader = HistoryReader::open(&path).await.map(drop);
    assert!(matches!(reader, Err(HistoryError::Corrupt(_))), "{reader:?}");
    let writer = HistoryWriter::open(&path).await.map(drop);
    assert!(matches!(writer, Err(HistoryError::Corrupt(_))), "{writer:?}");
}

#[tokio::test]
async fn a_reader_reports_a_directory_it_cannot_search_as_not_writable() {
    let dir = tempfile::tempdir().unwrap();
    let closed = dir.path().join("closed");
    std::fs::create_dir(&closed).unwrap();
    let path = closed.join("history.db");
    drop(HistoryWriter::open(&path).await.unwrap());
    std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(0o000)).unwrap();
    let reader = HistoryReader::open(&path).await.map(drop);
    std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(&reader, Err(HistoryError::DirectoryNotWritable(found)) if found == &closed), "{reader:?}");
}
