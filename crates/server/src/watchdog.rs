use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DEFAULT_INTERVAL: Duration = Duration::from_secs(5);
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(20);
pub const MAX_INTERVAL_SECS: u64 = 3_600;
pub const MAX_TIMEOUT_SECS: u64 = 3_600;
pub const DEFAULT_DUMP_DIR_NAME: &str = "watchdog-dumps";
const MAX_RETAINED_DUMPS: usize = 20;
const EXTERNAL_CAPTURE_TIMEOUT: Duration = Duration::from_secs(5);
const EXTERNAL_CAPTURE_MAX_BYTES: usize = 512 * 1024;
const EXTERNAL_POLL_INTERVAL: Duration = Duration::from_millis(25);
const DUMP_FILE_PREFIX: &str = "watchdog-hang-";
const DUMP_FILE_SUFFIX: &str = ".txt";

const PROCESS_STATUS_KEYS: &[&str] = &[
    "Name",
    "State",
    "Pid",
    "PPid",
    "Threads",
    "FDSize",
    "VmPeak",
    "VmSize",
    "VmRSS",
    "VmHWM",
    "voluntary_ctxt_switches",
    "nonvoluntary_ctxt_switches",
];

const LIMIT_PREFIXES: &[&str] = &[
    "Limit",
    "Max open files",
    "Max processes",
    "Max core file size",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchdogConfig {
    pub interval: Duration,
    pub timeout: Duration,
    pub dump_dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeSummary {
    pub workers: usize,
    pub alive_tasks: usize,
    pub global_queue_depth: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadSnapshot {
    pub tid: u64,
    pub comm: String,
    pub state: String,
    pub wchan: String,
    pub syscall: String,
    pub voluntary_ctxt_switches: Option<u64>,
    pub nonvoluntary_ctxt_switches: Option<u64>,
    pub kernel_stack: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FdSummary {
    pub total: usize,
    pub by_kind: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExternalBacktrace {
    Captured(String),
    Unavailable(String),
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagnosticReport {
    pub captured_at_unix_secs: u64,
    pub pid: u32,
    pub probe_seq: u64,
    pub timeout: Duration,
    pub runtime: RuntimeSummary,
    pub process_status: Vec<String>,
    pub limits: Vec<String>,
    pub fd_summary: FdSummary,
    pub threads: Vec<ThreadSnapshot>,
    pub external_backtrace: ExternalBacktrace,
    pub watchdog_backtrace: String,
}

enum ProbeOutcome {
    Pong,
    Stopped,
    RuntimeDropped,
    TimedOut,
}

#[derive(Default)]
struct ProbeState {
    stopped: bool,
    ack_seq: u64,
    dropped_seq: u64,
}

#[derive(Default)]
struct ProbeSignal {
    state: Mutex<ProbeState>,
    notify: Condvar,
}

struct ProbeAck {
    seq: u64,
    completed: bool,
    signal: Arc<ProbeSignal>,
}

impl ProbeAck {
    fn complete(&mut self) {
        self.completed = true;
        let mut state = self.signal.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.ack_seq = state.ack_seq.max(self.seq);
        drop(state);
        self.signal.notify.notify_all();
    }
}

impl Drop for ProbeAck {
    fn drop(&mut self) {
        if !self.completed {
            let mut state = self.signal.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            state.dropped_seq = state.dropped_seq.max(self.seq);
            drop(state);
            self.signal.notify.notify_all();
        }
    }
}

pub struct WatchdogGuard {
    signal: Arc<ProbeSignal>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl WatchdogGuard {
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        let mut state = self.signal.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.stopped = true;
        drop(state);
        self.signal.notify.notify_all();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for WatchdogGuard {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn spawn(handle: tokio::runtime::Handle, config: WatchdogConfig) -> std::io::Result<WatchdogGuard> {
    spawn_with_handler(handle, config, true, |report, dump_path| {
        let rendered = render_report(&report);
        let mut stderr = std::io::stderr().lock();
        let _ = writeln!(stderr, "=== VALLY SERVER WATCHDOG DETECTED RUNTIME HANG ===");
        match &dump_path {
            Some(path) => {
                let _ = writeln!(stderr, "watchdog dump: {}", path.display());
            }
            None => {
                let _ = writeln!(stderr, "watchdog dump: unavailable");
            }
        }
        let _ = writeln!(stderr, "{rendered}");
        let _ = stderr.flush();
        std::process::abort();
    })
}

pub fn spawn_with_handler<F>(
    handle: tokio::runtime::Handle,
    config: WatchdogConfig,
    capture_external: bool,
    on_hang: F,
) -> std::io::Result<WatchdogGuard>
where
    F: FnOnce(DiagnosticReport, Option<PathBuf>) + Send + 'static,
{
    let signal = Arc::new(ProbeSignal::default());
    let worker_signal = signal.clone();
    let thread = std::thread::Builder::new()
        .name("vally-watchdog".to_owned())
        .spawn(move || {
            run_watchdog_loop(handle, config, capture_external, worker_signal, on_hang);
        })?;
    Ok(WatchdogGuard { signal, thread: Some(thread) })
}

fn run_watchdog_loop<F>(
    handle: tokio::runtime::Handle,
    config: WatchdogConfig,
    capture_external: bool,
    signal: Arc<ProbeSignal>,
    on_hang: F,
) where
    F: FnOnce(DiagnosticReport, Option<PathBuf>),
{
    let mut seq: u64 = 0;
    loop {
        if is_stopped(&signal) {
            return;
        }
        seq = seq.saturating_add(1);
        let mut ack = ProbeAck { seq, completed: false, signal: signal.clone() };
        let _task = handle.spawn(async move {
            ack.complete();
        });
        match wait_for_probe(&signal, seq, config.timeout) {
            ProbeOutcome::Pong => {
                if wait_for_interval(&signal, config.interval) {
                    return;
                }
            }
            ProbeOutcome::Stopped | ProbeOutcome::RuntimeDropped => return,
            ProbeOutcome::TimedOut => {
                let report = collect_report(&handle, seq, config.timeout, capture_external);
                let dump_path = write_report_file(&config.dump_dir, &report);
                on_hang(report, dump_path);
                return;
            }
        }
    }
}

fn is_stopped(signal: &ProbeSignal) -> bool {
    signal.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).stopped
}

fn deadline_after(duration: Duration) -> Instant {
    let now = Instant::now();
    now.checked_add(duration).unwrap_or_else(|| now + Duration::from_secs(MAX_TIMEOUT_SECS))
}

fn probe_outcome(state: &ProbeState, seq: u64) -> Option<ProbeOutcome> {
    if state.stopped {
        return Some(ProbeOutcome::Stopped);
    }
    if state.ack_seq >= seq {
        return Some(ProbeOutcome::Pong);
    }
    if state.dropped_seq >= seq {
        return Some(ProbeOutcome::RuntimeDropped);
    }
    None
}

fn wait_for_probe(signal: &ProbeSignal, seq: u64, timeout: Duration) -> ProbeOutcome {
    let deadline = deadline_after(timeout);
    let mut state = signal.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    loop {
        if let Some(outcome) = probe_outcome(&state, seq) {
            return outcome;
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return ProbeOutcome::TimedOut;
        };
        if remaining.is_zero() {
            return ProbeOutcome::TimedOut;
        }
        let (guard, wait_result) = signal.notify.wait_timeout(state, remaining).unwrap_or_else(|poisoned| poisoned.into_inner());
        state = guard;
        if wait_result.timed_out() {
            return probe_outcome(&state, seq).unwrap_or(ProbeOutcome::TimedOut);
        }
    }
}

fn wait_for_interval(signal: &ProbeSignal, interval: Duration) -> bool {
    let deadline = deadline_after(interval);
    let mut state = signal.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    loop {
        if state.stopped {
            return true;
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return false;
        };
        if remaining.is_zero() {
            return false;
        }
        let (guard, wait_result) = signal.notify.wait_timeout(state, remaining).unwrap_or_else(|poisoned| poisoned.into_inner());
        state = guard;
        if state.stopped {
            return true;
        }
        if wait_result.timed_out() {
            return false;
        }
    }
}

fn collect_report(
    handle: &tokio::runtime::Handle,
    probe_seq: u64,
    timeout: Duration,
    capture_external: bool,
) -> DiagnosticReport {
    let captured_at_unix_secs = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs());
    let pid = std::process::id();
    let metrics = handle.metrics();
    let runtime = RuntimeSummary {
        workers: metrics.num_workers(),
        alive_tasks: metrics.num_alive_tasks(),
        global_queue_depth: metrics.global_queue_depth(),
    };
    let process_status = read_process_status(Path::new("/proc/self/status"));
    let limits = read_limits(Path::new("/proc/self/limits"));
    let fd_summary = read_fd_summary(Path::new("/proc/self/fd"));
    let threads = read_thread_snapshots(Path::new("/proc/self/task"));
    let external_backtrace = if capture_external {
        capture_external_backtrace(pid)
    } else {
        ExternalBacktrace::Skipped
    };
    let watchdog_backtrace = std::backtrace::Backtrace::force_capture().to_string();
    DiagnosticReport {
        captured_at_unix_secs,
        pid,
        probe_seq,
        timeout,
        runtime,
        process_status,
        limits,
        fd_summary,
        threads,
        external_backtrace,
        watchdog_backtrace,
    }
}

fn read_process_status(path: &Path) -> Vec<String> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    content
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            let key = key.trim();
            PROCESS_STATUS_KEYS.contains(&key).then(|| format!("{key}: {}", value.trim()))
        })
        .collect()
}

fn read_limits(path: &Path) -> Vec<String> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    content
        .lines()
        .filter(|line| LIMIT_PREFIXES.iter().any(|prefix| line.starts_with(prefix)))
        .map(|line| line.trim_end().to_owned())
        .collect()
}

fn read_fd_summary(path: &Path) -> FdSummary {
    let Ok(entries) = fs::read_dir(path) else {
        return FdSummary { total: 0, by_kind: BTreeMap::new() };
    };
    let mut total = 0usize;
    let mut by_kind: BTreeMap<String, usize> = BTreeMap::new();
    for entry in entries.flatten() {
        total += 1;
        let kind = match fs::read_link(entry.path()) {
            Ok(target) => classify_fd_target(&target.to_string_lossy()),
            Err(_) => "other".to_owned(),
        };
        *by_kind.entry(kind).or_default() += 1;
    }
    FdSummary { total, by_kind }
}

fn classify_fd_target(target: &str) -> String {
    if target.starts_with("socket:[") {
        return "socket".to_owned();
    }
    if target.starts_with("pipe:[") {
        return "pipe".to_owned();
    }
    if let Some(rest) = target.strip_prefix("anon_inode:") {
        let kind = rest.trim_matches(|ch| ch == '[' || ch == ']');
        if !kind.is_empty() && kind.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b':') {
            return format!("anon_inode:{kind}");
        }
        return "anon_inode:other".to_owned();
    }
    if target.starts_with('/') {
        return "file".to_owned();
    }
    "other".to_owned()
}

fn read_thread_snapshots(task_dir: &Path) -> Vec<ThreadSnapshot> {
    let Ok(entries) = fs::read_dir(task_dir) else {
        return Vec::new();
    };
    let mut tasks: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let tid = entry.file_name().to_str()?.parse::<u64>().ok()?;
            Some((tid, entry.path()))
        })
        .collect();
    tasks.sort_by_key(|(tid, _)| *tid);
    tasks.into_iter().map(|(tid, dir)| read_thread_snapshot(tid, &dir)).collect()
}

fn read_thread_snapshot(tid: u64, dir: &Path) -> ThreadSnapshot {
    let read_trimmed = |name: &str| {
        fs::read_to_string(dir.join(name))
            .ok()
            .map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "<unavailable>".to_owned())
    };
    let comm = read_trimmed("comm");
    let wchan = read_trimmed("wchan");
    let syscall = read_trimmed("syscall");
    let mut state = "<unavailable>".to_owned();
    let mut voluntary_ctxt_switches = None;
    let mut nonvoluntary_ctxt_switches = None;
    if let Ok(status) = fs::read_to_string(dir.join("status")) {
        for line in status.lines() {
            let Some((key, value)) = line.split_once(':') else { continue };
            match key.trim() {
                "State" => state = value.trim().to_owned(),
                "voluntary_ctxt_switches" => voluntary_ctxt_switches = value.trim().parse::<u64>().ok(),
                "nonvoluntary_ctxt_switches" => nonvoluntary_ctxt_switches = value.trim().parse::<u64>().ok(),
                _ => {}
            }
        }
    }
    let kernel_stack = fs::read_to_string(dir.join("stack"))
        .ok()
        .map(|text| text.trim_end().to_owned())
        .filter(|text| !text.is_empty());
    ThreadSnapshot {
        tid,
        comm,
        state,
        wchan,
        syscall,
        voluntary_ctxt_switches,
        nonvoluntary_ctxt_switches,
        kernel_stack,
    }
}

fn capture_external_backtrace(pid: u32) -> ExternalBacktrace {
    let mut output_file = match tempfile::tempfile() {
        Ok(file) => file,
        Err(err) => return ExternalBacktrace::Unavailable(format!("temp file failed: {err}")),
    };
    let stdout_file = match output_file.try_clone() {
        Ok(file) => file,
        Err(err) => return ExternalBacktrace::Unavailable(format!("stdout clone failed: {err}")),
    };
    let stderr_file = match output_file.try_clone() {
        Ok(file) => file,
        Err(err) => return ExternalBacktrace::Unavailable(format!("stderr clone failed: {err}")),
    };
    let mut child = match Command::new("gdb")
        .args([
            "-batch",
            "-ex",
            "set pagination off",
            "-ex",
            "thread apply all bt",
            "-p",
            &pid.to_string(),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_file))
        .stderr(Stdio::from(stderr_file))
        .spawn()
    {
        Ok(child) => child,
        Err(err) => return ExternalBacktrace::Unavailable(format!("gdb spawn failed: {err}")),
    };
    let deadline = Instant::now() + EXTERNAL_CAPTURE_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => {
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("gdb timed out".to_owned());
                };
                std::thread::sleep(remaining.min(EXTERNAL_POLL_INTERVAL));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(format!("gdb wait failed: {err}"));
            }
        }
    };
    let captured = read_capped_text(&mut output_file, EXTERNAL_CAPTURE_MAX_BYTES);
    classify_external_backtrace(status, captured)
}

fn is_gdb_attach_failure(output: &str) -> bool {
    output.contains("Could not attach to process")
        || output.contains("ptrace:")
        || output.contains("Operation not permitted")
        || output.contains("No stack.")
}

fn unavailable_with_output(reason: String, captured: &str) -> ExternalBacktrace {
    if captured.trim().is_empty() {
        ExternalBacktrace::Unavailable(reason)
    } else {
        ExternalBacktrace::Unavailable(format!("{reason}\n{}", captured.trim_end()))
    }
}

fn classify_external_backtrace(status: Result<std::process::ExitStatus, String>, captured: String) -> ExternalBacktrace {
    match status {
        Ok(exit) if exit.success() && captured.trim().is_empty() => ExternalBacktrace::Unavailable("gdb produced empty output".to_owned()),
        Ok(exit) if exit.success() && is_gdb_attach_failure(&captured) => ExternalBacktrace::Unavailable(captured.trim_end().to_owned()),
        Ok(exit) if exit.success() => ExternalBacktrace::Captured(captured),
        Ok(exit) => unavailable_with_output(format!("gdb exited with {exit}"), &captured),
        Err(reason) => unavailable_with_output(reason, &captured),
    }
}

fn read_capped_text(file: &mut fs::File, max_bytes: usize) -> String {
    if file.seek(SeekFrom::Start(0)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    let _ = file.take(limit).read_to_end(&mut buf);
    let truncated = buf.len() > max_bytes;
    if truncated {
        buf.truncate(max_bytes);
    }
    let mut text = String::from_utf8_lossy(&buf).into_owned();
    if truncated {
        text.push_str("\n...[truncated]");
    }
    text
}

pub fn render_report(report: &DiagnosticReport) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "=== VALLY SERVER WATCHDOG HANG REPORT ===");
    let _ = writeln!(out, "captured_at_unix_secs: {}", report.captured_at_unix_secs);
    let _ = writeln!(out, "pid: {}", report.pid);
    let _ = writeln!(out, "probe_seq: {}", report.probe_seq);
    let _ = writeln!(out, "timeout_ms: {}", report.timeout.as_millis());
    let _ = writeln!(out);
    let _ = writeln!(out, "[runtime]");
    let _ = writeln!(out, "workers: {}", report.runtime.workers);
    let _ = writeln!(out, "alive_tasks: {}", report.runtime.alive_tasks);
    let _ = writeln!(out, "global_queue_depth: {}", report.runtime.global_queue_depth);
    let _ = writeln!(out);
    let _ = writeln!(out, "[process_status]");
    if report.process_status.is_empty() {
        let _ = writeln!(out, "<unavailable>");
    } else {
        for line in &report.process_status {
            let _ = writeln!(out, "{line}");
        }
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "[limits]");
    if report.limits.is_empty() {
        let _ = writeln!(out, "<unavailable>");
    } else {
        for line in &report.limits {
            let _ = writeln!(out, "{line}");
        }
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "[fds]");
    let _ = writeln!(out, "total: {}", report.fd_summary.total);
    for (kind, count) in &report.fd_summary.by_kind {
        let _ = writeln!(out, "{kind}: {count}");
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "[threads]");
    if report.threads.is_empty() {
        let _ = writeln!(out, "<unavailable>");
    } else {
        for thread in &report.threads {
            let voluntary = thread.voluntary_ctxt_switches.map_or_else(|| "-".to_owned(), |v| v.to_string());
            let nonvoluntary = thread.nonvoluntary_ctxt_switches.map_or_else(|| "-".to_owned(), |v| v.to_string());
            let _ = writeln!(
                out,
                "tid={} comm={} state={} wchan={} syscall={} voluntary_ctxt_switches={} nonvoluntary_ctxt_switches={}",
                thread.tid, thread.comm, thread.state, thread.wchan, thread.syscall, voluntary, nonvoluntary
            );
            if let Some(stack) = &thread.kernel_stack {
                for line in stack.lines() {
                    let _ = writeln!(out, "  {line}");
                }
            }
        }
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "[external_backtrace]");
    match &report.external_backtrace {
        ExternalBacktrace::Captured(text) => {
            let _ = writeln!(out, "{}", text.trim_end());
        }
        ExternalBacktrace::Unavailable(reason) => {
            let _ = writeln!(out, "unavailable: {reason}");
        }
        ExternalBacktrace::Skipped => {
            let _ = writeln!(out, "skipped");
        }
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "[watchdog_backtrace]");
    let _ = writeln!(out, "{}", report.watchdog_backtrace.trim_end());
    out
}

fn write_report_file(dump_dir: &Path, report: &DiagnosticReport) -> Option<PathBuf> {
    fs::create_dir_all(dump_dir).ok()?;
    let rendered = render_report(report);
    let mut temp = tempfile::NamedTempFile::new_in(dump_dir).ok()?;
    temp.write_all(rendered.as_bytes()).ok()?;
    temp.flush().ok()?;
    let saved_path = persist_unique_dump(temp, dump_dir, report.captured_at_unix_secs, report.pid)?;
    prune_old_dumps(dump_dir, MAX_RETAINED_DUMPS);
    Some(saved_path)
}

fn persist_unique_dump(
    mut temp: tempfile::NamedTempFile,
    dump_dir: &Path,
    captured_at_unix_secs: u64,
    pid: u32,
) -> Option<PathBuf> {
    for attempt in 0..100u32 {
        let name = if attempt == 0 {
            format!("{DUMP_FILE_PREFIX}{captured_at_unix_secs}-pid{pid}{DUMP_FILE_SUFFIX}")
        } else {
            format!("{DUMP_FILE_PREFIX}{captured_at_unix_secs}-pid{pid}-{attempt}{DUMP_FILE_SUFFIX}")
        };
        let target = dump_dir.join(name);
        match temp.persist_noclobber(&target) {
            Ok(_) => return Some(target),
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = err.file;
            }
            Err(_) => return None,
        }
    }
    None
}

fn prune_old_dumps(dump_dir: &Path, max_retained: usize) {
    let Ok(entries) = fs::read_dir(dump_dir) else {
        return;
    };
    let mut dumps: Vec<((u64, SystemTime, String), PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let name = entry.file_name().to_str()?.to_owned();
            if !name.starts_with(DUMP_FILE_PREFIX) || !name.ends_with(DUMP_FILE_SUFFIX) {
                return None;
            }
            let key = dump_sort_key(&path, &name);
            Some((key, path))
        })
        .collect();
    if dumps.len() <= max_retained {
        return;
    }
    dumps.sort_by(|(a, _), (b, _)| a.cmp(b));
    let remove_count = dumps.len() - max_retained;
    for (_, path) in dumps.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

fn dump_sort_key(path: &Path, name: &str) -> (u64, SystemTime, String) {
    let parsed_secs = name
        .strip_prefix(DUMP_FILE_PREFIX)
        .and_then(|rest| rest.split('-').next())
        .and_then(|secs| secs.parse::<u64>().ok())
        .unwrap_or(0);
    let modified = fs::metadata(path)
        .and_then(|meta| meta.modified())
        .unwrap_or(UNIX_EPOCH);
    (parsed_secs, modified, name.to_owned())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Barrier, mpsc};
    use std::time::Duration;

    use super::*;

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
        let guard = spawn_with_handler(
            runtime.handle().clone(),
            WatchdogConfig {
                interval: Duration::from_millis(10),
                timeout: Duration::from_millis(200),
                dump_dir: dir.path().to_path_buf(),
            },
            false,
            move |_, _| {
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
        let guard = spawn_with_handler(
            runtime.handle().clone(),
            WatchdogConfig {
                interval: Duration::from_millis(10),
                timeout: Duration::from_millis(80),
                dump_dir: dir.path().to_path_buf(),
            },
            false,
            move |report, dump_path| {
                let _ = tx.send((report, dump_path));
            },
        )
        .unwrap();

        let (report, dump_path) = rx.recv_timeout(Duration::from_secs(3)).expect("hang handler must fire");
        release.wait();
        guard.stop();
        runtime.block_on(blocker).unwrap();

        assert_eq!(report.runtime.workers, 1);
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
        for section in [
            "=== VALLY SERVER WATCHDOG HANG REPORT ===",
            "[runtime]",
            "[process_status]",
            "[limits]",
            "[fds]",
            "[threads]",
            "[external_backtrace]",
            "[watchdog_backtrace]",
            "vally-wedge-w",
        ] {
            assert!(rendered.contains(section), "missing {section} in dump:\n{rendered}");
        }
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
        let guard = spawn_with_handler(
            runtime.handle().clone(),
            WatchdogConfig {
                interval: Duration::from_millis(10),
                timeout: Duration::from_millis(200),
                dump_dir: dir.path().to_path_buf(),
            },
            false,
            move |_, _| {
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
    fn gdb_ptrace_attach_failure_with_zero_exit_classifies_as_unavailable() {
        use std::os::unix::process::ExitStatusExt;

        let exit_ok = std::process::ExitStatus::from_raw(0);
        let ptrace_output = "Attaching to process 42\nCould not attach to process.\nptrace: Operation not permitted.\nNo stack.\n";
        let classified = classify_external_backtrace(Ok(exit_ok), ptrace_output.to_owned());
        assert_eq!(classified, ExternalBacktrace::Unavailable(ptrace_output.trim_end().to_owned()));

        let rendered = render_report(&DiagnosticReport {
            captured_at_unix_secs: 1_700_000_000,
            pid: 42,
            probe_seq: 1,
            timeout: Duration::from_secs(20),
            runtime: RuntimeSummary { workers: 1, alive_tasks: 0, global_queue_depth: 0 },
            process_status: Vec::new(),
            limits: Vec::new(),
            fd_summary: FdSummary { total: 0, by_kind: BTreeMap::new() },
            threads: Vec::new(),
            external_backtrace: classified,
            watchdog_backtrace: String::new(),
        });
        assert!(rendered.contains("[external_backtrace]\nunavailable: Attaching to process 42"), "{rendered}");

        let real_stack = "Thread 1 (Thread 0x7f000000):\n#0  0x00007f000001 in syscall ()\n#1  0x000055000001 in main ()\n";
        assert_eq!(
            classify_external_backtrace(Ok(exit_ok), real_stack.to_owned()),
            ExternalBacktrace::Captured(real_stack.to_owned())
        );
    }

    #[test]
    fn max_duration_timeout_and_interval_never_panic_and_stop_cleanly() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let triggered = Arc::new(AtomicBool::new(false));
        let triggered_flag = triggered.clone();
        let mut guard = spawn_with_handler(
            runtime.handle().clone(),
            WatchdogConfig {
                interval: Duration::MAX,
                timeout: Duration::MAX,
                dump_dir: dir.path().to_path_buf(),
            },
            false,
            move |_, _| {
                triggered_flag.store(true, Ordering::SeqCst);
            },
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(50));
        assert!(!guard.thread.as_ref().unwrap().is_finished());
        let thread = guard.thread.take().unwrap();
        guard.shutdown();
        thread.join().expect("watchdog thread must not panic");
        assert!(!triggered.load(Ordering::SeqCst));
    }
}
