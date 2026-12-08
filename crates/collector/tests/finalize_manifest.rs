use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use collector::calendar::Day;
use collector::finalize::{DEFAULT_SPILL_BUDGET_BYTES, ManifestOutcome, Options, check_manifest, fill_manifest, finalize_day, store_dir};
use collector::protocol::KeyName;
use collector::raw_write::{RawLine, RawWriter};
use serde_json::json;
use server::collected_store::manifest::{DayManifest, Difference, MANIFEST_FILE_NAME, ManifestEntry};
use tempfile::tempdir;

const DATE: u32 = 20_261_117;
const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const PARQUET: &str = "0B/000.parquet";

fn sealed_by_hand(data: &Path) {
    let day = store_dir(data, DATE);
    fs::create_dir_all(day.join("0B")).unwrap();
    fs::write(day.join(PARQUET), "abc").unwrap();
    fs::write(day.join("verify.json"), json!({"passed": true, "files": [{"path": PARQUET, "rows": 1, "bytes": 3}]}).to_string()).unwrap();
    fs::write(day.join("complete.json"), json!({"format_version": 1, "verify": {"passed": true}}).to_string()).unwrap();
}

fn warm(data: &Path, action: &str) -> Output {
    Command::new(env!("CARGO_BIN_EXE_collector")).args(["warm", action, "--data"]).arg(data).output().unwrap()
}

#[test]
fn finalize_seals_a_day_with_a_manifest_of_every_other_file() {
    let data = tempdir().unwrap();
    let mut writer = RawWriter::for_key(data.path(), KeyName::parse("k1").unwrap());
    let recv_ms = Day::from_yyyymmdd(DATE).unwrap().unix_ms_at_kst(9, 0);
    let frame = json!({"trnm": "REAL", "data": [{"type": "0B", "item": "005930_AL", "values": {"10": "100"}}]}).to_string();
    writer.write(&RawLine::Frame { recv_ms, text: &frame }).unwrap();
    writer.close().unwrap();
    let options = Options {
        data_dir: data.path().to_path_buf(),
        date: DATE,
        threads: 2,
        buckets: 4,
        verify_only: false,
        spill_budget_bytes: DEFAULT_SPILL_BUDGET_BYTES,
    };

    for _ in 0..2 {
        assert!(finalize_day(&options).unwrap().passed);
        let day = store_dir(data.path(), DATE);
        let manifest = DayManifest::read(&day).unwrap();
        assert_eq!(manifest.date, DATE);
        let listed: Vec<&str> = manifest.files.iter().map(|entry| entry.path.as_str()).collect();
        assert_eq!(listed.len(), 3, "{listed:?}");
        assert!(listed[0].starts_with("0B/") && listed[0].ends_with(".parquet"), "{listed:?}");
        assert_eq!(&listed[1..], ["complete.json", "verify.json"]);
        assert_eq!(check_manifest(&day, DATE).unwrap(), []);
    }
}

#[test]
fn filling_records_size_and_sha256_once_and_keeps_the_first_manifest() {
    let data = tempdir().unwrap();
    sealed_by_hand(data.path());
    let day = store_dir(data.path(), DATE);

    assert_eq!(fill_manifest(data.path(), DATE).unwrap(), ManifestOutcome::Written);
    let manifest = DayManifest::read(&day).unwrap();
    assert_eq!(manifest.files[0], ManifestEntry { path: PARQUET.to_owned(), bytes: 3, sha256: ABC_SHA256.to_owned() });

    let first = fs::read(day.join(MANIFEST_FILE_NAME)).unwrap();
    fs::write(day.join(PARQUET), "abd").unwrap();
    assert_eq!(fill_manifest(data.path(), DATE).unwrap(), ManifestOutcome::Present);
    assert_eq!(fs::read(day.join(MANIFEST_FILE_NAME)).unwrap(), first);
}

#[test]
fn checking_reports_changed_resized_missing_and_unlisted_files() {
    let data = tempdir().unwrap();
    sealed_by_hand(data.path());
    let day = store_dir(data.path(), DATE);
    fill_manifest(data.path(), DATE).unwrap();
    let path = PARQUET.to_owned();

    fs::write(day.join(PARQUET), "abd").unwrap();
    assert_eq!(check_manifest(&day, DATE).unwrap(), [Difference::Content { path: path.clone() }]);

    fs::write(day.join(PARQUET), "ab").unwrap();
    assert_eq!(check_manifest(&day, DATE).unwrap(), [Difference::Size { path: path.clone(), listed: 3, found: 2 }]);

    fs::rename(day.join(PARQUET), day.join("0B/001.parquet")).unwrap();
    assert_eq!(
        check_manifest(&day, DATE).unwrap(),
        [Difference::Missing { path }, Difference::Unlisted { path: "0B/001.parquet".to_owned() }]
    );
    assert!(check_manifest(&day, DATE + 1).is_err());
}

#[test]
fn filling_refuses_a_day_that_is_not_sealed_or_no_longer_matches_its_verification() {
    let data = tempdir().unwrap();
    sealed_by_hand(data.path());
    let day = store_dir(data.path(), DATE);

    fs::write(day.join(PARQUET), "truncated-or-grown").unwrap();
    assert!(fill_manifest(data.path(), DATE).is_err());
    fs::write(day.join(PARQUET), "abc").unwrap();
    fs::write(day.join("complete.json"), json!({"format_version": 1, "verify": {"passed": false}}).to_string()).unwrap();
    assert!(fill_manifest(data.path(), DATE).is_err());
    fs::remove_file(day.join("complete.json")).unwrap();
    assert!(fill_manifest(data.path(), DATE).is_err());
    assert!(!day.join(MANIFEST_FILE_NAME).exists());
}

#[test]
fn the_commands_fill_missing_manifests_and_fail_when_a_day_differs() {
    let data = tempdir().unwrap();
    sealed_by_hand(data.path());

    assert!(!warm(data.path(), "verify").status.success());
    let filled = warm(data.path(), "manifest");
    assert!(filled.status.success(), "{filled:?}");
    assert!(String::from_utf8_lossy(&filled.stdout).contains("1일 씀"));
    assert!(warm(data.path(), "verify").status.success());

    fs::write(store_dir(data.path(), DATE).join(PARQUET), "abd").unwrap();
    let failed = warm(data.path(), "verify");
    assert_eq!(failed.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&failed.stderr).contains(PARQUET));
    assert_eq!(warm(data.path(), "nothing").status.code(), Some(2));
}
