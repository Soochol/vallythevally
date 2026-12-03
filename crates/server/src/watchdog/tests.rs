use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier, mpsc};
use std::time::{Duration, Instant};

use super::dump::{DUMP_FILE_PREFIX, DUMP_FILE_SUFFIX, MAX_RETAINED_DUMPS, prune_old_dumps};
use super::report::{
    DiagnosticReport, EXTERNAL_CAPTURE_MAX_BYTES, ExternalBacktrace, FdSummary, HangTarget, RuntimeSummary,
    classify_external_backtrace, classify_fd_target, external_backtrace_command, render_report,
    run_command_with_output,
};
use super::{
    HubProbe, MAX_INTERVAL_SECS, MAX_TIMEOUT_SECS, WatchdogConfig, abort_on_hang, spawn_with_handler,
};

const STDERR_LOCK_CHILD_DUMP_DIR_ENV: &str = "VALLY_WATCHDOG_TEST_STDERR_LOCK_DUMP_DIR";

#[test]
fn watchdog_config_validates_bounds_and_exposes_getters() {
    let dir = PathBuf::from("/tmp/watchdog-dumps");
    assert!(WatchdogConfig::new(Duration::ZERO, Duration::from_secs(5), dir.clone()).is_err());
    assert!(WatchdogConfig::new(Duration::from_secs(5), Duration::ZERO, dir.clone()).is_err());
    assert!(WatchdogConfig::new(Duration::from_secs(MAX_INTERVAL_SECS) + Duration::from_nanos(1), Duration::from_secs(5), dir.clone()).is_err());
    assert!(WatchdogConfig::new(Duration::from_secs(5), Duration::from_secs(MAX_TIMEOUT_SECS) + Duration::from_nanos(1), dir.clone()).is_err());
    assert!(WatchdogConfig::new(Duration::MAX, Duration::MAX, dir.clone()).is_err());

    let valid_min = WatchdogConfig::new(Duration::from_millis(1), Duration::from_millis(2), dir.clone()).unwrap();
    assert_eq!(valid_min.interval(), Duration::from_millis(1));
    assert_eq!(valid_min.timeout(), Duration::from_millis(2));
    assert_eq!(valid_min.dump_dir(), Path::new("/tmp/watchdog-dumps"));

    let valid_max = WatchdogConfig::new(
        Duration::from_secs(MAX_INTERVAL_SECS),
        Duration::from_secs(MAX_TIMEOUT_SECS),
        dir,
    )
    .unwrap();
    assert_eq!(valid_max.interval(), Duration::from_secs(MAX_INTERVAL_SECS));
    assert_eq!(valid_max.timeout(), Duration::from_secs(MAX_TIMEOUT_SECS));
}

#[test]
fn healthy_runtime_probes_succeed_and_stop_exits_cleanly() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let triggered = Arc::new(AtomicBool::new(false));
    let triggered_flag = triggered.clone();
    let config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_millis(200),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let guard = spawn_with_handler(
        runtime.handle().clone(),
        config,
        None,
        false,
        move |_, _, _| {
            triggered_flag.store(true, Ordering::SeqCst);
        },
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(60));
    guard.stop();
    assert!(!triggered.load(Ordering::SeqCst));
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn wedged_single_worker_runtime_triggers_handler_and_writes_diagnostic_dump() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .thread_name("vally-wedge-w")
        .enable_all()
        .build()
        .unwrap();
    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let entered_worker = entered.clone();
    let release_worker = release.clone();
    let blocker = runtime.spawn(async move {
        entered_worker.wait();
        release_worker.wait();
    });
    entered.wait();

    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::channel();
    let config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_millis(80),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let guard = spawn_with_handler(
        runtime.handle().clone(),
        config,
        None,
        false,
        move |report, rendered, dump_path| {
            let _ = tx.send((report, rendered, dump_path));
        },
    )
    .unwrap();

    let (report, rendered_from_handler, dump_path) = rx.recv_timeout(Duration::from_secs(3)).expect("hang handler must fire");
    release.wait();
    guard.stop();
    runtime.block_on(blocker).unwrap();

    assert_eq!(report.runtime.workers, 1);
    assert_eq!(report.hang_target, HangTarget::Runtime);
    assert!(report.fd_summary.total > 0);
    assert!(!report.threads.is_empty());
    assert!(
        report.threads.iter().any(|thread| thread.comm == "vally-wedge-w"),
        "threads: {:?}",
        report.threads.iter().map(|t| &t.comm).collect::<Vec<_>>()
    );
    assert_eq!(report.external_backtrace, ExternalBacktrace::Skipped);

    let dump_path = dump_path.expect("dump file path");
    assert!(dump_path.starts_with(dir.path()));
    let rendered = fs::read_to_string(&dump_path).unwrap();
    assert_eq!(rendered, rendered_from_handler);
    for section in [
        "=== VALLY SERVER WATCHDOG HANG REPORT ===",
        "hang_target: runtime",
        "[runtime]",
        "[process_status]",
        "[limits]",
        "[fds]",
        "[threads]",
        "[external_backtrace]",
        "vally-wedge-w",
    ] {
        assert!(rendered.contains(section), "missing {section} in dump:\n{rendered}");
    }
    assert!(!rendered.contains("[watchdog_backtrace]"), "unexpected watchdog_backtrace section:\n{rendered}");
}

#[test]
fn runtime_drop_exits_watchdog_cleanly_without_firing_hang_handler() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let triggered = Arc::new(AtomicBool::new(false));
    let triggered_flag = triggered.clone();
    let config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_millis(200),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let guard = spawn_with_handler(
        runtime.handle().clone(),
        config,
        None,
        false,
        move |_, _, _| {
            triggered_flag.store(true, Ordering::SeqCst);
        },
    )
    .unwrap();
    drop(runtime);
    std::thread::sleep(Duration::from_millis(60));
    guard.stop();
    assert!(!triggered.load(Ordering::SeqCst));
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn dump_retention_prunes_oldest_dumps_and_keeps_unrelated_files() {
    let dir = tempfile::tempdir().unwrap();
    let keep_other = dir.path().join("notes.txt");
    fs::write(&keep_other, "keep").unwrap();
    for idx in 0..(MAX_RETAINED_DUMPS + 5) {
        let secs = 1_700_000_000u64 + idx as u64;
        let file = dir.path().join(format!("{DUMP_FILE_PREFIX}{secs}-pid42{DUMP_FILE_SUFFIX}"));
        fs::write(file, format!("dump-{idx}")).unwrap();
    }
    prune_old_dumps(dir.path(), MAX_RETAINED_DUMPS);
    assert!(keep_other.exists());
    let mut remaining: Vec<String> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.starts_with(DUMP_FILE_PREFIX) && name.ends_with(DUMP_FILE_SUFFIX))
        .collect();
    remaining.sort();
    assert_eq!(remaining.len(), MAX_RETAINED_DUMPS);
    assert_eq!(remaining.first().map(String::as_str), Some("watchdog-hang-1700000005-pid42.txt"));
    assert_eq!(remaining.last().map(String::as_str), Some("watchdog-hang-1700000024-pid42.txt"));
}

#[test]
fn fd_target_classification_never_exposes_file_paths() {
    assert_eq!(classify_fd_target("socket:[12345]"), "socket");
    assert_eq!(classify_fd_target("pipe:[999]"), "pipe");
    assert_eq!(classify_fd_target("anon_inode:[eventpoll]"), "anon_inode:eventpoll");
    assert_eq!(classify_fd_target("anon_inode:inotify"), "anon_inode:inotify");
    assert_eq!(classify_fd_target("/home/dev/.config/vally/server.env"), "file");
    assert_eq!(classify_fd_target("weird:target"), "other");
}

#[test]
fn external_backtrace_command_uses_timeout_and_safe_gdb_flags() {
    let (program, args) = external_backtrace_command(4242);
    assert_eq!(program, "timeout");
    assert!(!args.iter().any(|arg| arg == "-k"), "unexpected -k flag in args: {args:?}");
    assert_eq!(
        args,
        vec![
            "-s",
            "KILL",
            "5s",
            "gdb",
            "-nx",
            "-batch",
            "-iex",
            "set debuginfod enabled off",
            "-iex",
            "set pagination off",
            "-iex",
            "set print frame-arguments none",
            "-ex",
            "thread apply all bt",
            "-p",
            "4242",
        ]
    );
}

#[cfg(unix)]
#[test]
fn classify_external_backtrace_handles_timeout_attach_failure_and_valid_stack() {
    use std::os::unix::process::ExitStatusExt;

    let exit_124 = std::process::ExitStatus::from_raw(124 << 8);
    assert_eq!(
        classify_external_backtrace(Ok(exit_124), String::new()),
        ExternalBacktrace::Unavailable("gdb timed out".to_owned())
    );
    let exit_137 = std::process::ExitStatus::from_raw(137 << 8);
    assert_eq!(
        classify_external_backtrace(Ok(exit_137), "partial trace\n".to_owned()),
        ExternalBacktrace::Unavailable("gdb timed out\npartial trace".to_owned())
    );

    let exit_ok = std::process::ExitStatus::from_raw(0);
    let ptrace_output = "Attaching to process 42\nCould not attach to process.\nptrace: Operation not permitted.\nNo stack.\n";
    let classified = classify_external_backtrace(Ok(exit_ok), ptrace_output.to_owned());
    assert_eq!(classified, ExternalBacktrace::Unavailable(ptrace_output.trim_end().to_owned()));

    let rendered = render_report(&DiagnosticReport {
        captured_at_unix_secs: 1_700_000_000,
        pid: 42,
        probe_seq: 1,
        timeout: Duration::from_secs(20),
        hang_target: HangTarget::Runtime,
        runtime: RuntimeSummary { workers: 1, alive_tasks: 0, global_queue_depth: 0 },
        process_status: Vec::new(),
        limits: Vec::new(),
        fd_summary: FdSummary { total: 0, by_kind: BTreeMap::new() },
        threads: Vec::new(),
        external_backtrace: classified,
    });
    assert!(rendered.contains("[external_backtrace]\nunavailable: Attaching to process 42"), "{rendered}");
    assert!(!rendered.contains("[watchdog_backtrace]"), "{rendered}");

    let real_stack = "Thread 1 (Thread 0x7f000000):\n#0  0x00007f000001 in syscall ()\n#1  0x000055000001 in main ()\n";
    assert_eq!(
        classify_external_backtrace(Ok(exit_ok), real_stack.to_owned()),
        ExternalBacktrace::Captured(real_stack.to_owned())
    );
}

#[cfg(unix)]
#[test]
fn run_command_with_output_kills_slow_child_via_timeout_within_budget() {
    let started = Instant::now();
    let args = vec![
        "-s".to_owned(),
        "KILL".to_owned(),
        "0.2s".to_owned(),
        "sleep".to_owned(),
        "30".to_owned(),
    ];
    let (status, captured) = run_command_with_output(
        "timeout",
        &args,
        &[],
        Duration::from_secs(3),
        EXTERNAL_CAPTURE_MAX_BYTES,
    );
    let elapsed = started.elapsed();
    assert!(elapsed < Duration::from_secs(2), "timeout took too long: {elapsed:?}");
    let exit = status.expect("timeout must exit cleanly");
    assert!(matches!(exit.code(), Some(124 | 137)), "unexpected timeout exit code: {exit:?}");
    assert_eq!(
        classify_external_backtrace(Ok(exit), captured),
        ExternalBacktrace::Unavailable("gdb timed out".to_owned())
    );
}

#[cfg(unix)]
#[test]
fn wedged_runtime_holding_stderr_lock_still_writes_dump_and_aborts() {
    use std::os::unix::process::ExitStatusExt;

    if let Some(dump_dir) = std::env::var_os(STDERR_LOCK_CHILD_DUMP_DIR_ENV) {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("vally-stderr-w")
            .enable_all()
            .build()
            .unwrap();
        let locked = Arc::new(Barrier::new(2));
        let locked_worker = locked.clone();
        let never_release = Arc::new(Barrier::new(2));
        let never_release_worker = never_release.clone();
        runtime.spawn(async move {
            let _stderr_guard = std::io::stderr().lock();
            locked_worker.wait();
            never_release_worker.wait();
        });
        locked.wait();
        let config = WatchdogConfig::new(
            Duration::from_millis(10),
            Duration::from_millis(80),
            PathBuf::from(dump_dir),
        )
        .unwrap();
        let _guard = spawn_with_handler(runtime.handle().clone(), config, None, false, abort_on_hang).unwrap();
        std::thread::sleep(Duration::from_secs(10));
        std::process::exit(0);
    }

    let dir = tempfile::tempdir().unwrap();
    let exe = std::env::current_exe().unwrap();
    let mut child = Command::new(exe)
        .args([
            "--exact",
            "watchdog::tests::wedged_runtime_holding_stderr_lock_still_writes_dump_and_aborts",
            "--nocapture",
        ])
        .env(STDERR_LOCK_CHILD_DUMP_DIR_ENV, dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let _unread_stderr = child.stderr.take();

    let deadline = Instant::now() + Duration::from_secs(6);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("child process did not abort within 6s while stderr lock was held");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(status.signal(), Some(6), "expected SIGABRT (6), got {status:?}");

    let dumps: Vec<PathBuf> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(DUMP_FILE_PREFIX) && name.ends_with(DUMP_FILE_SUFFIX))
        })
        .collect();
    assert_eq!(dumps.len(), 1, "expected one watchdog dump file, got {dumps:?}");
    let contents = fs::read_to_string(&dumps[0]).unwrap();
    assert!(contents.contains("=== VALLY SERVER WATCHDOG HANG REPORT ==="), "{contents}");
    assert!(contents.contains("vally-stderr-w"), "{contents}");
    assert!(!contents.contains("[watchdog_backtrace]"), "{contents}");
}

#[test]
fn wedged_market_hub_on_healthy_multi_worker_runtime_triggers_dump_with_hub_target() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("vally-hub-w")
        .enable_all()
        .build()
        .unwrap();
    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let entered_hub = entered.clone();
    let release_hub = release.clone();
    let (ping_tx, mut ping_rx) = tokio::sync::mpsc::unbounded_channel::<tokio::sync::oneshot::Sender<()>>();
    let hub_task = runtime.spawn(async move {
        if let Some(reply) = ping_rx.recv().await {
            entered_hub.wait();
            release_hub.wait();
            let _ = reply.send(());
        }
    });

    let probe: HubProbe = Arc::new(move || {
        let ping_tx = ping_tx.clone();
        Box::pin(async move {
            let (reply, rx) = tokio::sync::oneshot::channel();
            if ping_tx.send(reply).is_err() {
                return false;
            }
            rx.await.is_ok()
        })
    });

    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::channel();
    let config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_millis(80),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let guard = spawn_with_handler(
        runtime.handle().clone(),
        config,
        Some(probe),
        false,
        move |report, rendered, dump_path| {
            let _ = tx.send((report, rendered, dump_path));
        },
    )
    .unwrap();

    entered.wait();
    let runtime_still_responsive = runtime.block_on(async {
        tokio::time::timeout(Duration::from_millis(200), tokio::spawn(async { 42 })).await
    });
    assert_eq!(runtime_still_responsive.unwrap().unwrap(), 42);

    let (report, rendered_from_handler, dump_path) = rx.recv_timeout(Duration::from_secs(3)).expect("hub hang handler must fire");
    release.wait();
    guard.stop();
    runtime.block_on(hub_task).unwrap();

    assert_eq!(report.runtime.workers, 2);
    assert_eq!(report.hang_target, HangTarget::MarketHub);
    assert!(report.threads.iter().any(|thread| thread.comm == "vally-hub-w"));
    let dump_path = dump_path.expect("dump file path");
    let rendered = fs::read_to_string(&dump_path).unwrap();
    assert_eq!(rendered, rendered_from_handler);
    assert!(rendered.contains("hang_target: market_hub\n"), "{rendered}");
}

#[test]
fn wedged_runtime_after_hub_ping_reply_classifies_as_runtime_hang() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .thread_name("vally-f1-w")
        .enable_all()
        .build()
        .unwrap();
    let (wedge_tx, wedge_rx) = tokio::sync::oneshot::channel::<()>();
    let entered_wedge = Arc::new(Barrier::new(2));
    let release_wedge = Arc::new(Barrier::new(2));
    let entered_worker = entered_wedge.clone();
    let release_worker = release_wedge.clone();
    let blocker = runtime.spawn(async move {
        let _ = wedge_rx.await;
        entered_worker.wait();
        release_worker.wait();
    });

    let (probe_entered_tx, probe_entered_rx) = mpsc::sync_channel(1);
    let (reply_tx, reply_rx) = tokio::sync::oneshot::channel::<()>();
    let first_probe = Arc::new(std::sync::Mutex::new(Some((probe_entered_tx, reply_rx))));
    let probe: HubProbe = Arc::new(move || {
        let first = first_probe.lock().unwrap().take();
        Box::pin(async move {
            match first {
                Some((entered, reply)) => {
                    let _ = entered.send(());
                    reply.await.is_ok()
                }
                None => std::future::pending().await,
            }
        })
    });

    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::channel();
    let config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_millis(80),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let guard = spawn_with_handler(
        runtime.handle().clone(),
        config,
        Some(probe),
        false,
        move |report, rendered, dump_path| {
            let _ = tx.send((report, rendered, dump_path));
        },
    )
    .unwrap();

    probe_entered_rx.recv_timeout(Duration::from_secs(2)).expect("probe must enter first poll");
    let _ = wedge_tx.send(());
    entered_wedge.wait();
    let _ = reply_tx.send(());

    let (report, rendered, dump_path) = rx.recv_timeout(Duration::from_secs(3)).expect("runtime hang handler must fire");
    release_wedge.wait();
    guard.stop();
    runtime.block_on(blocker).unwrap();

    assert_eq!(report.hang_target, HangTarget::Runtime);
    assert!(rendered.contains("hang_target: runtime\n"), "{rendered}");
    assert!(dump_path.is_some());
}

#[test]
fn closed_market_hub_triggers_hub_closed_target_while_runtime_drop_exits_cleanly() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::channel();
    let config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_secs(10),
        dir.path().to_path_buf(),
    )
    .unwrap();
    let closed_probe: HubProbe = Arc::new(|| Box::pin(async { false }));
    let started = Instant::now();
    let guard = spawn_with_handler(
        runtime.handle().clone(),
        config,
        Some(closed_probe),
        false,
        move |report, rendered, dump_path| {
            let _ = tx.send((report, rendered, dump_path));
        },
    )
    .unwrap();

    let (report, rendered, dump_path) = rx.recv_timeout(Duration::from_secs(3)).expect("closed hub handler must fire immediately");
    let elapsed = started.elapsed();
    guard.stop();
    assert!(elapsed < Duration::from_secs(2), "closed hub waited too long: {elapsed:?}");
    assert_eq!(report.hang_target, HangTarget::MarketHubClosed);
    assert!(rendered.contains("hang_target: market_hub_closed\n"), "{rendered}");
    assert!(dump_path.is_some());

    let drop_runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    let drop_dir = tempfile::tempdir().unwrap();
    let triggered = Arc::new(AtomicBool::new(false));
    let triggered_flag = triggered.clone();
    let (drop_tx, mut drop_rx) = tokio::sync::mpsc::unbounded_channel::<tokio::sync::oneshot::Sender<()>>();
    drop_runtime.spawn(async move {
        while let Some(reply) = drop_rx.recv().await {
            let _ = reply.send(());
        }
    });
    let live_probe: HubProbe = Arc::new(move || {
        let drop_tx = drop_tx.clone();
        Box::pin(async move {
            let (reply, rx) = tokio::sync::oneshot::channel();
            if drop_tx.send(reply).is_err() {
                return false;
            }
            rx.await.is_ok()
        })
    });
    let drop_config = WatchdogConfig::new(
        Duration::from_millis(10),
        Duration::from_millis(200),
        drop_dir.path().to_path_buf(),
    )
    .unwrap();
    let drop_guard = spawn_with_handler(
        drop_runtime.handle().clone(),
        drop_config,
        Some(live_probe),
        false,
        move |_, _, _| {
            triggered_flag.store(true, Ordering::SeqCst);
        },
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(40));
    drop(drop_runtime);
    std::thread::sleep(Duration::from_millis(60));
    drop_guard.stop();
    assert!(!triggered.load(Ordering::SeqCst));
    assert_eq!(fs::read_dir(drop_dir.path()).unwrap().count(), 0);
}
