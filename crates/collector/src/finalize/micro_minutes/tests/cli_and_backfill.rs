use std::fs;
use std::io;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};

use serde_json::json;
use server::shared_data::{daily_micro_path, micro_minutes};
use tempfile::tempdir;

use super::*;
use crate::finalize::complete::COMPLETE_FILE_NAME;
use crate::finalize::daily_micro::write_daily_micro;
use crate::finalize::micro_minutes::{MicroMinutesRangeOptions, backfill_micro_minutes, write_micro_minutes};
use crate::finalize::prune::{CompleteState, read_day_facts};
use crate::finalize::{finalize_day_with_shared, store_dir, write_store};

#[test]
fn backfill_rejects_unverified_wrong_version_and_corrupt_complete_json() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let bad_cases = [
        (DATE_1, json!({"format_version": 1, "date": DATE_1, "verify": {"passed": false}, "stocks": []}).to_string()),
        (DATE_2, json!({"format_version": 2, "date": DATE_2, "verify": {"passed": true}, "stocks": []}).to_string()),
        (DATE_3, "{corrupt-json".to_owned()),
        (DATE_4, json!({"format_version": 1, "date": DATE_4, "verify": {"passed": true}}).to_string()),
    ];
    for (date, body) in &bad_cases {
        let store = store_dir(&data, *date);
        fs::create_dir_all(&store).unwrap();
        fs::write(store.join(COMPLETE_FILE_NAME), body).unwrap();
        assert!(write_micro_minutes(&data, &shared, *date, 1, 8).is_err());
    }

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_4,
        threads: 2,
        buckets: 8,
        overwrite: false,
    })
    .unwrap();
    assert!(report.written.is_empty());
    assert!(report.skipped.is_empty());
    assert!(report.failed.is_empty());
    for (date, _) in bad_cases {
        assert!(!micro_minutes::day_dir(&shared, &date.to_string()).exists());
    }
}

#[test]
fn backfill_respects_complete_json_range_and_overwrite_flag() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    for date in [DATE_1, DATE_3] {
        finalize_synthetic_day(&data, &shared, date, 8);
    }
    emit_synthetic_day(&data, DATE_2);
    let written = write_store(&day_options(&data, DATE_2, 8)).unwrap();
    fs::rename(&written.store_dir, store_dir(&data, DATE_2)).unwrap();

    fs::remove_dir_all(micro_minutes::day_dir(&shared, &DATE_1.to_string())).unwrap();
    let sentinel = micro_minutes::day_dir(&shared, &DATE_3.to_string()).join("keep.marker");
    fs::write(&sentinel, b"existing").unwrap();

    let range_opts = MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_3,
        threads: 2,
        buckets: 8,
        overwrite: false,
    };
    let first = backfill_micro_minutes(&range_opts).unwrap();
    assert_eq!(first.written.iter().map(|r| r.date).collect::<Vec<_>>(), vec![DATE_1]);
    assert_eq!(first.skipped, vec![DATE_3]);
    assert!(first.failed.is_empty());
    assert!(!micro_minutes::day_dir(&shared, &DATE_2.to_string()).exists());
    assert!(sentinel.is_file());

    let overwrite_opts = MicroMinutesRangeOptions { overwrite: true, ..range_opts };
    let second = backfill_micro_minutes(&overwrite_opts).unwrap();
    assert_eq!(second.written.iter().map(|r| r.date).collect::<Vec<_>>(), vec![DATE_1, DATE_3]);
    assert!(second.skipped.is_empty());
    assert!(second.failed.is_empty());
    assert!(!sentinel.exists());
}

#[derive(Clone, Default)]
struct CapturedWriter {
    buf: Arc<Mutex<Vec<u8>>>,
}

impl io::Write for CapturedWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.lock().unwrap().extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn finalize_day_with_shared_succeeds_and_warns_when_micro_minutes_write_fails() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&shared).unwrap();
    fs::write(micro_minutes::root_dir(&shared), b"not-a-directory").unwrap();
    emit_synthetic_day(&data, DATE_1);

    let captured = CapturedWriter::default();
    let writer_handle = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .with_writer(move || writer_handle.clone())
        .finish();

    let report = tracing::subscriber::with_default(subscriber, || finalize_day_with_shared(&day_options(&data, DATE_1, 8), &shared)).unwrap();
    assert!(report.passed);
    assert!(store_dir(&data, DATE_1).join(COMPLETE_FILE_NAME).is_file());
    assert!(daily_micro_path(&shared, DATE_1).is_file());

    let logged = String::from_utf8(captured.buf.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("분 요약 파일을 쓰지 못했습니다"), "expected warn log, got: {logged}");
}

#[test]
fn single_date_cli_fails_on_missing_unverified_or_corrupt_complete_json() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let run_cli = |extra: &[&str]| {
        let mut argv = vec![
            "--micro-minutes".to_owned(),
            "--data".to_owned(),
            data.to_str().unwrap().to_owned(),
            "--shared".to_owned(),
            shared.to_str().unwrap().to_owned(),
        ];
        argv.extend(extra.iter().map(|token| (*token).to_owned()));
        crate::finalize::run(&argv)
    };

    assert_eq!(run_cli(&["--date", &DATE_1.to_string()]), ExitCode::FAILURE);

    let store_failed = store_dir(&data, DATE_2);
    fs::create_dir_all(&store_failed).unwrap();
    fs::write(
        store_failed.join(COMPLETE_FILE_NAME),
        json!({"format_version": 1, "date": DATE_2, "verify": {"passed": false, "buckets": 4}, "stocks": []}).to_string(),
    )
    .unwrap();
    assert_eq!(run_cli(&["--date", &DATE_2.to_string()]), ExitCode::FAILURE);

    let store_corrupt = store_dir(&data, DATE_3);
    fs::create_dir_all(&store_corrupt).unwrap();
    fs::write(store_corrupt.join(COMPLETE_FILE_NAME), "{corrupt").unwrap();
    assert_eq!(run_cli(&["--date", &DATE_3.to_string()]), ExitCode::FAILURE);

    assert_eq!(run_cli(&["--from", &DATE_1.to_string(), "--to", &DATE_3.to_string()]), ExitCode::SUCCESS);

    finalize_synthetic_day(&data, &shared, DATE_4, 4);
    let day_dir = micro_minutes::day_dir(&shared, &DATE_4.to_string());
    fs::remove_dir_all(&day_dir).unwrap();

    assert_eq!(run_cli(&["--date", &DATE_4.to_string(), "--buckets", "4"]), ExitCode::SUCCESS);
    assert!(day_dir.is_dir());

    let sentinel = day_dir.join("keep.marker");
    fs::write(&sentinel, b"stay").unwrap();
    assert_eq!(run_cli(&["--date", &DATE_4.to_string(), "--buckets", "4"]), ExitCode::SUCCESS);
    assert_eq!(fs::read(&sentinel).unwrap(), b"stay");

    assert_eq!(run_cli(&["--date", &DATE_4.to_string(), "--buckets", "4", "--overwrite"]), ExitCode::SUCCESS);
    assert!(!sentinel.exists());
}

#[test]
fn daily_micro_and_prune_preserve_optional_complete_json_fields() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");

    let store_v2_no_verify = store_dir(&data, DATE_1);
    fs::create_dir_all(&store_v2_no_verify).unwrap();
    fs::write(
        store_v2_no_verify.join(COMPLETE_FILE_NAME),
        json!({"format_version": 2, "stocks": [{"code": SILENT_STOCK, "registered": true}]}).to_string(),
    )
    .unwrap();
    let v2_report = write_daily_micro(&data, &shared, DATE_1, 1).unwrap();
    assert_eq!(v2_report.stocks, 0);

    let store_v1_no_verify = store_dir(&data, DATE_2);
    fs::create_dir_all(&store_v1_no_verify).unwrap();
    fs::write(
        store_v1_no_verify.join(COMPLETE_FILE_NAME),
        json!({"format_version": 1, "stocks": [{"code": SILENT_STOCK, "registered": true}]}).to_string(),
    )
    .unwrap();
    let v1_report = write_daily_micro(&data, &shared, DATE_2, 1).unwrap();
    assert_eq!(v1_report.stocks, 1);
    assert_eq!(read_day_facts(&data, DATE_2).complete, CompleteState::Unreadable);

    let store_no_stocks = store_dir(&data, DATE_3);
    fs::create_dir_all(&store_no_stocks).unwrap();
    fs::write(
        store_no_stocks.join(COMPLETE_FILE_NAME),
        json!({"verify": {"passed": true}, "raw_files": {}}).to_string(),
    )
    .unwrap();
    assert_eq!(read_day_facts(&data, DATE_3).complete, CompleteState::Verified);
    assert!(write_micro_minutes(&data, &shared, DATE_3, 1, 4).is_err());

    let store_v2_verified = store_dir(&data, DATE_4);
    fs::create_dir_all(&store_v2_verified).unwrap();
    fs::write(
        store_v2_verified.join(COMPLETE_FILE_NAME),
        json!({"format_version": 2, "verify": {"passed": true}}).to_string(),
    )
    .unwrap();
    assert_eq!(read_day_facts(&data, DATE_4).complete, CompleteState::Unreadable);
}
