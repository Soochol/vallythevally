use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const EXTERNAL_CAPTURE_TIMEOUT_SECS: u64 = 5;
const EXTERNAL_CAPTURE_TIMEOUT: Duration = Duration::from_secs(EXTERNAL_CAPTURE_TIMEOUT_SECS);
const EXTERNAL_CAPTURE_SAFETY_MARGIN: Duration = Duration::from_secs(3);
pub(super) const EXTERNAL_CAPTURE_MAX_BYTES: usize = 512 * 1024;
const EXTERNAL_POLL_INTERVAL: Duration = Duration::from_millis(25);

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
pub(super) struct RuntimeSummary {
    pub(super) workers: usize,
    pub(super) alive_tasks: usize,
    pub(super) global_queue_depth: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ThreadSnapshot {
    pub(super) tid: u64,
    pub(super) comm: String,
    pub(super) state: String,
    pub(super) wchan: String,
    pub(super) syscall: String,
    pub(super) voluntary_ctxt_switches: Option<u64>,
    pub(super) nonvoluntary_ctxt_switches: Option<u64>,
    pub(super) kernel_stack: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct FdSummary {
    pub(super) total: usize,
    pub(super) by_kind: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ExternalBacktrace {
    Captured(String),
    Unavailable(String),
    Skipped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HangTarget {
    Runtime,
    MarketHub,
    MarketHubClosed,
}

impl HangTarget {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            HangTarget::Runtime => "runtime",
            HangTarget::MarketHub => "market_hub",
            HangTarget::MarketHubClosed => "market_hub_closed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DiagnosticReport {
    pub(super) captured_at_unix_secs: u64,
    pub(super) pid: u32,
    pub(super) probe_seq: u64,
    pub(super) timeout: Duration,
    pub(super) hang_target: HangTarget,
    pub(super) runtime: RuntimeSummary,
    pub(super) process_status: Vec<String>,
    pub(super) limits: Vec<String>,
    pub(super) fd_summary: FdSummary,
    pub(super) threads: Vec<ThreadSnapshot>,
    pub(super) external_backtrace: ExternalBacktrace,
}

pub(super) fn collect_report(
    handle: &tokio::runtime::Handle,
    probe_seq: u64,
    timeout: Duration,
    hang_target: HangTarget,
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
    DiagnosticReport {
        captured_at_unix_secs,
        pid,
        probe_seq,
        timeout,
        hang_target,
        runtime,
        process_status,
        limits,
        fd_summary,
        threads,
        external_backtrace,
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

pub(super) fn classify_fd_target(target: &str) -> String {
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

pub(super) fn external_backtrace_command(pid: u32) -> (&'static str, Vec<String>) {
    (
        "timeout",
        vec![
            "-s".to_owned(),
            "KILL".to_owned(),
            format!("{EXTERNAL_CAPTURE_TIMEOUT_SECS}s"),
            "gdb".to_owned(),
            "-nx".to_owned(),
            "-batch".to_owned(),
            "-iex".to_owned(),
            "set debuginfod enabled off".to_owned(),
            "-iex".to_owned(),
            "set pagination off".to_owned(),
            "-iex".to_owned(),
            "set print frame-arguments none".to_owned(),
            "-ex".to_owned(),
            "thread apply all bt".to_owned(),
            "-p".to_owned(),
            pid.to_string(),
        ],
    )
}

pub(super) fn run_command_with_output(
    program: &str,
    args: &[String],
    envs: &[(&str, &str)],
    safety_timeout: Duration,
    max_bytes: usize,
) -> (Result<ExitStatus, String>, String) {
    let mut output_file = match tempfile::tempfile() {
        Ok(file) => file,
        Err(err) => return (Err(format!("temp file failed: {err}")), String::new()),
    };
    let stdout_file = match output_file.try_clone() {
        Ok(file) => file,
        Err(err) => return (Err(format!("stdout clone failed: {err}")), String::new()),
    };
    let stderr_file = match output_file.try_clone() {
        Ok(file) => file,
        Err(err) => return (Err(format!("stderr clone failed: {err}")), String::new()),
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_file))
        .stderr(Stdio::from(stderr_file));
    for &(key, value) in envs {
        command.env(key, value);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => return (Err(format!("{program} spawn failed: {err}")), String::new()),
    };
    let deadline = Instant::now() + safety_timeout;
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
                break Err(format!("{program} wait failed: {err}"));
            }
        }
    };
    let captured = read_capped_text(&mut output_file, max_bytes);
    (status, captured)
}

fn capture_external_backtrace(pid: u32) -> ExternalBacktrace {
    let (program, args) = external_backtrace_command(pid);
    let (status, captured) = run_command_with_output(
        program,
        &args,
        &[("DEBUGINFOD_URLS", "")],
        EXTERNAL_CAPTURE_TIMEOUT + EXTERNAL_CAPTURE_SAFETY_MARGIN,
        EXTERNAL_CAPTURE_MAX_BYTES,
    );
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

pub(super) fn classify_external_backtrace(status: Result<ExitStatus, String>, captured: String) -> ExternalBacktrace {
    match status {
        Ok(exit) if matches!(exit.code(), Some(124 | 137)) => unavailable_with_output("gdb timed out".to_owned(), &captured),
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

pub(super) fn render_report(report: &DiagnosticReport) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "=== VALLY SERVER WATCHDOG HANG REPORT ===");
    let _ = writeln!(out, "captured_at_unix_secs: {}", report.captured_at_unix_secs);
    let _ = writeln!(out, "pid: {}", report.pid);
    let _ = writeln!(out, "probe_seq: {}", report.probe_seq);
    let _ = writeln!(out, "timeout_ms: {}", report.timeout.as_millis());
    let _ = writeln!(out, "hang_target: {}", report.hang_target.as_str());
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
    out
}
