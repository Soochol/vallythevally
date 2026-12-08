use std::fs;
#[cfg(target_os = "linux")]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{Duration, Instant};

use collector::finalize::{check_manifest, fill_manifest, raw_days_without_complete, store_dir};
use collector::fs_util::{day_placement_lock_folder, hold_day_placement};
use collector::warm::{MoveReport, WARM_DIR_VARIABLE, move_sealed_days};
use serde_json::json;
use server::collected_store::warm::{WARM_ROOT_MARK_FILE_NAME, day_dir, pointer_path, warm_root};
use tempfile::{TempDir, tempdir};

const OLD: u32 = 20_261_110;
const MIDDLE: u32 = 20_261_111;
const NEW: u32 = 20_261_112;
const PARQUET: &str = "0B/000.parquet";

struct Roots {
    data: TempDir,
    warm: TempDir,
}

impl Roots {
    fn with_days(days: &[u32]) -> Roots {
        let roots = Roots { data: tempdir().unwrap(), warm: tempdir().unwrap() };
        fs::write(roots.warm.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
        for &date in days {
            seal(roots.data.path(), date);
        }
        roots
    }

    fn local(&self, date: u32) -> PathBuf {
        store_dir(self.data.path(), date)
    }

    fn archived(&self, date: u32) -> PathBuf {
        store_dir(self.warm.path(), date)
    }

    fn run(&self, keep_days: usize) -> MoveReport {
        move_sealed_days(self.data.path(), self.warm.path(), keep_days).unwrap()
    }

    fn assert_moved(&self, date: u32) {
        assert!(!self.local(date).exists(), "{date}");
        assert_eq!(check_manifest(&self.archived(date), date).unwrap(), [], "{date}");
        assert_eq!(fs::read_to_string(self.archived(date).join(PARQUET)).unwrap(), format!("rows of {date}"));
    }

    fn assert_stayed(&self, date: u32) {
        assert!(self.local(date).join(PARQUET).is_file(), "{date}");
    }
}

fn seal(data: &Path, date: u32) {
    let day = store_dir(data, date);
    fs::create_dir_all(day.join("0B")).unwrap();
    let rows = format!("rows of {date}");
    fs::write(day.join(PARQUET), &rows).unwrap();
    fs::write(day.join("verify.json"), json!({"passed": true, "files": [{"path": PARQUET, "rows": 1, "bytes": rows.len()}]}).to_string()).unwrap();
    fs::write(day.join("complete.json"), json!({"format_version": 1, "date": date, "verify": {"passed": true}}).to_string()).unwrap();
    fill_manifest(data, date).unwrap();
}

fn copy_tree(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy_tree(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

fn names(folder: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut names: Vec<String> = entries.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

fn failed_days(report: &MoveReport) -> Vec<u32> {
    report.failed.iter().map(|(date, _)| *date).collect()
}

fn command(data: &Path, warm: Option<&str>, extra: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_collector"));
    command.args(["warm", "move", "--data"]).arg(data).args(extra).env_remove(WARM_DIR_VARIABLE);
    if let Some(warm) = warm {
        command.env(WARM_DIR_VARIABLE, warm);
    }
    command.output().unwrap()
}

#[test]
fn only_days_older_than_the_kept_window_move_and_the_pointer_names_the_warm_root() {
    let roots = Roots::with_days(&[OLD, MIDDLE, NEW]);

    let report = roots.run(2);

    assert_eq!((report.moved, report.cleaned, report.failed), (vec![OLD], Vec::new(), Vec::new()));
    roots.assert_moved(OLD);
    roots.assert_stayed(MIDDLE);
    roots.assert_stayed(NEW);
    assert_eq!(warm_root(roots.data.path()), Some(fs::canonicalize(roots.warm.path()).unwrap()));
    assert_eq!(day_dir(roots.data.path(), &OLD.to_string()), fs::canonicalize(roots.archived(OLD)).unwrap());
    let again = roots.run(2);
    assert_eq!((again.moved, again.cleaned, again.failed), (Vec::new(), Vec::new(), Vec::new()));
}

#[test]
fn the_command_does_nothing_without_a_warm_root_and_keeps_thirty_days_by_default() {
    let roots = Roots::with_days(&[OLD, NEW]);
    let before = names(&roots.data.path().join("store"));

    for warm in [None, Some("")] {
        let output = command(roots.data.path(), warm, &["--keep-days", "1"]);
        assert!(output.status.success(), "{output:?}");
    }
    assert_eq!(names(&roots.data.path().join("store")), before);
    assert!(!pointer_path(roots.data.path()).exists());

    let warm = roots.warm.path().to_str().unwrap();
    assert!(command(roots.data.path(), Some(warm), &[]).status.success());
    roots.assert_stayed(OLD);
    assert_eq!(command(roots.data.path(), Some(warm), &["--keep-days", "0"]).status.code(), Some(2));
    assert!(command(roots.data.path(), Some(warm), &["--keep-days", "1"]).status.success());
    roots.assert_moved(OLD);

    let verify = Command::new(env!("CARGO_BIN_EXE_collector")).args(["warm", "verify", "--data"]).arg(roots.data.path()).output().unwrap();
    assert!(String::from_utf8_lossy(&verify.stdout).contains("2일 통과"), "{verify:?}");
    let refill = Command::new(env!("CARGO_BIN_EXE_collector")).args(["warm", "manifest", "--data"]).arg(roots.data.path()).output().unwrap();
    assert!(refill.status.success(), "{refill:?}");
}

#[test]
fn a_warm_root_without_its_mark_is_refused_before_anything_is_written() {
    let roots = Roots::with_days(&[OLD, NEW]);
    fs::remove_file(roots.warm.path().join(WARM_ROOT_MARK_FILE_NAME)).unwrap();

    assert!(move_sealed_days(roots.data.path(), roots.warm.path(), 1).is_err());
    let output = command(roots.data.path(), roots.warm.path().to_str(), &["--keep-days", "1"]);

    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains(WARM_ROOT_MARK_FILE_NAME));
    assert_eq!(names(roots.warm.path()), Vec::<String>::new());
    assert!(!pointer_path(roots.data.path()).exists());
    roots.assert_stayed(OLD);
}

#[test]
fn a_warm_root_that_overlaps_the_data_folder_is_refused() {
    let roots = Roots::with_days(&[OLD, NEW]);
    let inside = roots.data.path().join("archive");
    fs::create_dir_all(&inside).unwrap();
    for warm in [roots.data.path(), inside.as_path()] {
        fs::write(warm.join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
        assert!(move_sealed_days(roots.data.path(), warm, 1).is_err(), "{}", warm.display());
    }
    roots.assert_stayed(OLD);
}

#[cfg(unix)]
#[test]
fn a_warm_store_that_is_the_local_store_deletes_nothing() {
    let roots = Roots::with_days(&[OLD, NEW]);
    std::os::unix::fs::symlink(roots.data.path().join("store"), roots.warm.path().join("store")).unwrap();

    let report = roots.run(1);

    assert_eq!((report.moved.clone(), failed_days(&report)), (Vec::new(), vec![OLD]));
    roots.assert_stayed(OLD);
}

#[test]
fn a_half_written_copy_is_thrown_away_and_made_again() {
    let roots = Roots::with_days(&[OLD, NEW]);
    let temporary = roots.warm.path().join("store").join(format!("{OLD}.tmp"));
    fs::create_dir_all(temporary.join("0B")).unwrap();
    fs::write(temporary.join(PARQUET), "ro").unwrap();
    fs::write(temporary.join("stray"), "x").unwrap();

    let report = roots.run(1);

    assert_eq!((report.moved, report.failed), (vec![OLD], Vec::new()));
    roots.assert_moved(OLD);
    assert!(!temporary.exists());
}

#[test]
fn a_published_copy_left_beside_its_local_day_finishes_the_move() {
    let roots = Roots::with_days(&[OLD, NEW]);
    copy_tree(&roots.local(OLD), &roots.archived(OLD));

    let report = roots.run(1);

    assert_eq!((report.moved, report.failed), (vec![OLD], Vec::new()));
    roots.assert_moved(OLD);
}

#[test]
fn an_interrupted_removal_is_finished_only_while_the_warm_copy_still_passes() {
    let roots = Roots::with_days(&[OLD, NEW]);
    copy_tree(&roots.local(OLD), &roots.archived(OLD));
    let leftover = roots.data.path().join("store").join(format!("{OLD}.moved-1"));
    fs::rename(roots.local(OLD), &leftover).unwrap();
    fs::remove_file(leftover.join("manifest.json")).unwrap();

    fs::write(roots.archived(OLD).join(PARQUET), "rows of damaged!").unwrap();
    let refused = roots.run(1);
    assert_eq!((refused.cleaned.clone(), failed_days(&refused)), (Vec::new(), vec![OLD]));
    assert!(leftover.join(PARQUET).is_file());

    fs::write(roots.archived(OLD).join(PARQUET), format!("rows of {OLD}")).unwrap();
    let finished = roots.run(1);
    assert_eq!((finished.cleaned, finished.failed), (vec![OLD], Vec::new()));
    assert!(!leftover.exists());
    roots.assert_moved(OLD);
}

#[test]
fn a_day_that_fails_a_check_stays_on_the_ssd_while_the_others_move() {
    let roots = Roots::with_days(&[OLD, MIDDLE, NEW]);
    fs::write(roots.local(OLD).join(PARQUET), "rows of 20261199").unwrap();

    let report = roots.run(1);

    assert_eq!((report.moved.clone(), failed_days(&report)), (vec![MIDDLE], vec![OLD]));
    roots.assert_stayed(OLD);
    assert!(!roots.archived(OLD).exists());
    roots.assert_moved(MIDDLE);
}

#[test]
fn a_damaged_or_different_warm_copy_never_costs_the_local_day() {
    let roots = Roots::with_days(&[OLD, MIDDLE, NEW]);
    copy_tree(&roots.local(OLD), &roots.archived(OLD));
    fs::write(roots.archived(OLD).join(PARQUET), "rows of damaged!").unwrap();
    seal(roots.warm.path(), MIDDLE);
    fs::write(roots.archived(MIDDLE).join("manifest.json"), "{}").unwrap();

    let report = roots.run(1);

    assert_eq!(failed_days(&report), vec![OLD, MIDDLE]);
    roots.assert_stayed(OLD);
    roots.assert_stayed(MIDDLE);
}

#[test]
fn a_self_consistent_warm_copy_of_other_content_is_not_taken_for_the_local_day() {
    let roots = Roots::with_days(&[OLD, NEW]);
    seal(roots.warm.path(), OLD);
    let other = roots.archived(OLD);
    fs::write(other.join("complete.json"), json!({"format_version": 1, "date": OLD, "verify": {"passed": true}, "rewritten": true}).to_string()).unwrap();
    fs::remove_file(other.join("manifest.json")).unwrap();
    fill_manifest(roots.warm.path(), OLD).unwrap();

    let report = roots.run(1);

    assert_eq!(failed_days(&report), vec![OLD]);
    roots.assert_stayed(OLD);
}

#[test]
fn a_day_without_a_manifest_or_with_an_unlisted_file_is_reported_and_kept() {
    let roots = Roots::with_days(&[OLD, MIDDLE, NEW]);
    fs::remove_file(roots.local(OLD).join("manifest.json")).unwrap();
    fs::write(roots.local(MIDDLE).join("note.txt"), "kept by hand").unwrap();

    let report = roots.run(1);

    assert_eq!(failed_days(&report), vec![OLD, MIDDLE]);
    roots.assert_stayed(OLD);
    roots.assert_stayed(MIDDLE);
}

#[test]
fn a_new_warm_root_is_refused_while_the_old_one_alone_holds_days() {
    let roots = Roots::with_days(&[OLD, NEW]);
    roots.run(1);
    let other = tempdir().unwrap();
    fs::write(other.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();

    assert!(move_sealed_days(roots.data.path(), other.path(), 1).is_err());
    assert_eq!(warm_root(roots.data.path()), Some(fs::canonicalize(roots.warm.path()).unwrap()));

    copy_tree(&roots.archived(OLD), &store_dir(other.path(), OLD));
    assert!(move_sealed_days(roots.data.path(), other.path(), 1).is_ok());
    assert_eq!(warm_root(roots.data.path()), Some(fs::canonicalize(other.path()).unwrap()));
}

#[test]
fn an_unmounted_old_warm_root_is_not_taken_for_an_empty_one() {
    let roots = Roots::with_days(&[OLD, NEW]);
    roots.run(1);
    let announced = warm_root(roots.data.path());
    let unmounted = tempdir().unwrap();
    for name in [WARM_ROOT_MARK_FILE_NAME, "store"] {
        fs::rename(roots.warm.path().join(name), unmounted.path().join(name)).unwrap();
    }
    let other = tempdir().unwrap();
    fs::write(other.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();

    assert!(move_sealed_days(roots.data.path(), other.path(), 1).is_err());
    assert_eq!(warm_root(roots.data.path()), announced);

    for name in [WARM_ROOT_MARK_FILE_NAME, "store"] {
        fs::rename(unmounted.path().join(name), roots.warm.path().join(name)).unwrap();
    }
    assert_eq!(day_dir(roots.data.path(), &OLD.to_string()), fs::canonicalize(roots.archived(OLD)).unwrap());
}

#[test]
fn a_local_folder_without_its_seal_does_not_hide_the_moved_day() {
    let roots = Roots::with_days(&[OLD, NEW]);
    roots.run(1);
    fs::create_dir_all(roots.local(OLD)).unwrap();
    fs::write(roots.local(OLD).join("manifest.json"), "{}").unwrap();

    assert_eq!(day_dir(roots.data.path(), &OLD.to_string()), fs::canonicalize(roots.archived(OLD)).unwrap());
}

#[cfg(target_os = "linux")]
fn a_thread_waits_for_a_lock_in(folder: &Path) -> bool {
    let inodes: Vec<String> = fs::read_dir(folder).unwrap().map(|entry| format!(":{}", entry.unwrap().metadata().unwrap().ino())).collect();
    fs::read_to_string("/proc/locks").unwrap().lines().any(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        fields.contains(&"->") && fields.iter().any(|field| inodes.iter().any(|inode| field.ends_with(inode.as_str())))
    })
}

#[cfg(target_os = "linux")]
#[test]
fn a_manifest_is_not_written_while_the_day_is_being_placed_elsewhere() {
    let roots = Roots::with_days(&[OLD]);
    let day = roots.local(OLD);
    fs::remove_file(day.join("manifest.json")).unwrap();
    let placement = hold_day_placement(roots.data.path()).unwrap();
    let lock_folder = day_placement_lock_folder(roots.data.path());
    let data = roots.data.path().to_path_buf();

    let filling = std::thread::spawn(move || fill_manifest(&data, OLD));
    let deadline = Instant::now() + Duration::from_secs(10);
    while !a_thread_waits_for_a_lock_in(&lock_folder) {
        assert!(!filling.is_finished(), "배치 잠금을 기다리지 않고 끝났다");
        assert!(Instant::now() < deadline, "배치 잠금을 기다리는 것이 보이지 않는다");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(!day.join("manifest.json").exists());
    fs::remove_dir_all(&day).unwrap();
    drop(placement);

    assert!(filling.join().unwrap().is_err());
    assert!(!day.exists());
}

#[test]
fn verifying_fails_when_the_announced_warm_root_cannot_be_reached() {
    let roots = Roots::with_days(&[OLD, NEW]);
    roots.run(1);
    fs::remove_file(roots.warm.path().join(WARM_ROOT_MARK_FILE_NAME)).unwrap();

    let verify = Command::new(env!("CARGO_BIN_EXE_collector")).args(["warm", "verify", "--data"]).arg(roots.data.path()).output().unwrap();

    assert_eq!(verify.status.code(), Some(1), "{verify:?}");
}

#[test]
fn a_moved_day_whose_raw_is_still_there_is_not_pending_finalization() {
    let roots = Roots::with_days(&[OLD, NEW]);
    fs::create_dir_all(roots.data.path().join("raw").join(OLD.to_string())).unwrap();
    roots.run(1);

    assert_eq!(raw_days_without_complete(roots.data.path(), NEW).unwrap(), Vec::<u32>::new());
}
