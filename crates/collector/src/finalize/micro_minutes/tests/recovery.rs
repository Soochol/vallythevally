use std::fs;
use std::io;
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use server::shared_data::micro_minutes;
use tempfile::tempdir;

use super::*;
use crate::finalize::complete::REPLACED_SUFFIX;
use crate::finalize::micro_minutes::{
    MicroMinutesDayOptions, MicroMinutesRangeOptions, backfill_micro_minutes, write_micro_minutes,
    write_micro_minutes_day, write_micro_minutes_with_hook,
};
use crate::finalize::{recover_interrupted_swap, store_dir};

#[test]
fn micro_minutes_write_is_idempotent_and_preserves_old_dir_on_failure() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    finalize_synthetic_day(&data, &shared, DATE_1, 8);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let first_snapshot = snapshot_dir_bytes(&day_dir);

    let second = write_micro_minutes(&data, &shared, DATE_1, 2, 8).unwrap();
    assert_eq!(second.dir, day_dir);
    let second_snapshot = snapshot_dir_bytes(&day_dir);
    assert_eq!(first_snapshot, second_snapshot);

    let sentinel = day_dir.join("sentinel.keep");
    fs::write(&sentinel, b"old-version").unwrap();
    let failure = write_micro_minutes_with_hook(&data, &shared, DATE_1, 1, 8, |_| Err(io::Error::other("injected write failure")));
    assert!(failure.is_err());
    assert_eq!(fs::read(&sentinel).unwrap(), b"old-version");
    assert!(!micro_minutes::day_dir(&shared, &format!(".{DATE_1}.tmp-{}", std::process::id())).exists());
}

#[cfg(unix)]
#[test]
fn swap_failure_cleans_up_tmp_dir_and_preserves_published_dir() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    finalize_synthetic_day(&data, &shared, DATE_1, 4);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let sentinel = day_dir.join("preserved.sentinel");
    fs::write(&sentinel, b"before-swap").unwrap();

    let tmp_dir = micro_minutes::day_dir(&shared, &format!(".{DATE_1}.tmp-{}", std::process::id()));
    let poisoned_once = Mutex::new(false);
    let result = write_micro_minutes_with_hook(&data, &shared, DATE_1, 1, 4, |_| {
        let mut poisoned = poisoned_once.lock().unwrap();
        if !*poisoned {
            *poisoned = true;
            let unreadable = tmp_dir.join("unreadable.block");
            fs::write(&unreadable, b"block-sync").unwrap();
            fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();
        }
        Ok(())
    });

    assert!(result.is_err());
    assert!(!tmp_dir.exists());
    assert_eq!(fs::read(&sentinel).unwrap(), b"before-swap");
}

#[test]
fn backfill_without_overwrite_recovers_interrupted_swap_and_skips_existing_day() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    finalize_synthetic_day(&data, &shared, DATE_1, 8);

    let published = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let old_dir = micro_minutes::day_dir(&shared, &format!("{DATE_1}{REPLACED_SUFFIX}12345"));
    fs::rename(&published, &old_dir).unwrap();
    let marker = old_dir.join("preserved.marker");
    fs::write(&marker, b"from-before-crash").unwrap();

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_1,
        threads: 2,
        buckets: 8,
        overwrite: false,
    })
    .unwrap();
    assert!(report.written.is_empty());
    assert_eq!(report.skipped, vec![DATE_1]);
    assert!(report.failed.is_empty());
    assert!(!old_dir.exists());
    assert_eq!(fs::read(published.join("preserved.marker")).unwrap(), b"from-before-crash");
}

#[test]
fn concurrent_writers_serialize_on_root_lock_and_use_pid_scoped_tmp_dir() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    finalize_synthetic_day(&data, &shared, DATE_1, 4);

    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let release_rx = Mutex::new(release_rx);
    let observed_tmp = Arc::new(Mutex::new(false));
    let observed_tmp_a = Arc::clone(&observed_tmp);
    let data_a = data.clone();
    let shared_a = shared.clone();

    let handle_a = thread::spawn(move || {
        let entered_tx = Mutex::new(Some(entered_tx));
        write_micro_minutes_with_hook(&data_a, &shared_a, DATE_1, 1, 4, |_| {
            if let Some(tx) = entered_tx.lock().unwrap().take() {
                let expected_tmp = micro_minutes::day_dir(&shared_a, &format!(".{DATE_1}.tmp-{}", std::process::id()));
                *observed_tmp_a.lock().unwrap() = expected_tmp.is_dir();
                tx.send(()).unwrap();
                release_rx.lock().unwrap().recv().unwrap();
            }
            Ok(())
        })
    });

    entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(*observed_tmp.lock().unwrap());

    let (done_b_tx, done_b_rx) = mpsc::channel();
    let data_b = data.clone();
    let shared_b = shared.clone();
    let handle_b = thread::spawn(move || {
        let res = write_micro_minutes(&data_b, &shared_b, DATE_1, 1, 4);
        let _ = done_b_tx.send(());
        res
    });

    assert!(done_b_rx.recv_timeout(Duration::from_millis(120)).is_err());
    release_tx.send(()).unwrap();

    handle_a.join().unwrap().unwrap();
    handle_b.join().unwrap().unwrap();
    assert!(!micro_minutes::day_dir(&shared, &format!(".{DATE_1}.tmp-{}", std::process::id())).exists());
}

#[test]
fn global_lock_cleans_stale_tmp_dirs_across_all_dates() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    finalize_synthetic_day(&data, &shared, DATE_1, 4);

    let root = micro_minutes::root_dir(&shared);
    let stale_other_1 = root.join(format!(".{DATE_2}.tmp-99999"));
    let stale_other_2 = root.join(format!(".{DATE_3}.tmp-88888"));
    let unrelated_dotfile = root.join(".keep");
    fs::create_dir_all(&stale_other_1).unwrap();
    fs::create_dir_all(&stale_other_2).unwrap();
    fs::write(&unrelated_dotfile, b"keep").unwrap();

    write_micro_minutes(&data, &shared, DATE_1, 2, 4).unwrap();
    assert!(!stale_other_1.exists());
    assert!(!stale_other_2.exists());
    assert!(unrelated_dotfile.is_file());

    let stale_on_skip = root.join(format!(".{DATE_4}.tmp-77777"));
    fs::create_dir_all(&stale_on_skip).unwrap();

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_1,
        threads: 2,
        buckets: 4,
        overwrite: false,
    })
    .unwrap();
    assert_eq!(report.skipped, vec![DATE_1]);
    assert!(!stale_on_skip.exists());
    assert!(unrelated_dotfile.is_file());
}

#[cfg(unix)]
#[test]
fn overwrite_false_refuses_non_directory_and_swap_recovery_does_not_block_other_dates() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    for date in [DATE_1, DATE_2, DATE_3, DATE_4] {
        finalize_synthetic_day(&data, &shared, date, 4);
    }

    let root = micro_minutes::root_dir(&shared);
    let day_1 = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let day_2 = micro_minutes::day_dir(&shared, &DATE_2.to_string());
    let day_3 = micro_minutes::day_dir(&shared, &DATE_3.to_string());
    let day_4 = micro_minutes::day_dir(&shared, &DATE_4.to_string());

    fs::remove_dir_all(&day_1).unwrap();
    fs::write(&day_1, b"not-a-dir").unwrap();
    let day_1_old = root.join(format!("{DATE_1}{REPLACED_SUFFIX}100"));
    fs::create_dir_all(&day_1_old).unwrap();

    fs::remove_dir_all(&day_2).unwrap();
    let symlink_target = dir.path().join("external-dir");
    fs::create_dir_all(&symlink_target).unwrap();
    std::os::unix::fs::symlink(&symlink_target, &day_2).unwrap();

    fs::remove_dir_all(&day_3).unwrap();

    let day_4_old = root.join(format!("{DATE_4}{REPLACED_SUFFIX}200"));
    fs::rename(&day_4, &day_4_old).unwrap();
    fs::write(day_4_old.join("recovered.marker"), b"ok").unwrap();

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_4,
        threads: 2,
        buckets: 4,
        overwrite: false,
    })
    .unwrap();

    assert_eq!(report.written.iter().map(|item| item.date).collect::<Vec<_>>(), vec![DATE_3]);
    assert_eq!(report.skipped, vec![DATE_4]);
    let failed_dates: Vec<u32> = report.failed.iter().map(|(date, _)| *date).collect();
    assert_eq!(failed_dates, vec![DATE_1, DATE_2]);

    assert_eq!(fs::read(&day_1).unwrap(), b"not-a-dir");
    assert!(day_1_old.is_dir());
    assert!(fs::symlink_metadata(&day_2).unwrap().file_type().is_symlink());
    assert!(day_3.is_dir());
    assert!(!day_4_old.exists());
    assert_eq!(fs::read(day_4.join("recovered.marker")).unwrap(), b"ok");

    let single_err = write_micro_minutes_day(&MicroMinutesDayOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        date: DATE_1,
        threads: 2,
        buckets: 4,
        overwrite: false,
    })
    .unwrap_err();
    assert_eq!(single_err.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&day_1).unwrap(), b"not-a-dir");
}

#[test]
fn recover_interrupted_swap_skips_non_directory_published_path() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let store = data.join("store");
    fs::create_dir_all(&store).unwrap();

    let published = store_dir(&data, DATE_1);
    let old_dir = store.join(format!("{DATE_1}{REPLACED_SUFFIX}100"));
    fs::write(&published, b"stray-file").unwrap();
    fs::create_dir_all(&old_dir).unwrap();

    recover_interrupted_swap(&data, DATE_1).unwrap();
    assert_eq!(fs::read(&published).unwrap(), b"stray-file");
    assert!(old_dir.is_dir());
}
