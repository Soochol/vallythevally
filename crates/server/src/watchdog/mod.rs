mod dump;
mod report;
#[cfg(test)]
mod tests;

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use self::report::DiagnosticReport;

pub const DEFAULT_INTERVAL: Duration = Duration::from_secs(5);
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(20);
pub const MAX_INTERVAL_SECS: u64 = 3_600;
pub const MAX_TIMEOUT_SECS: u64 = 3_600;
pub const DEFAULT_DUMP_DIR_NAME: &str = "watchdog-dumps";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchdogConfigError(pub String);

impl fmt::Display for WatchdogConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for WatchdogConfigError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchdogConfig {
    interval: Duration,
    timeout: Duration,
    dump_dir: PathBuf,
}

impl WatchdogConfig {
    pub fn new(interval: Duration, timeout: Duration, dump_dir: PathBuf) -> Result<Self, WatchdogConfigError> {
        if interval.is_zero() || interval > Duration::from_secs(MAX_INTERVAL_SECS) {
            return Err(WatchdogConfigError(format!(
                "watchdog interval must be > 0 and <= {MAX_INTERVAL_SECS}s: {interval:?}"
            )));
        }
        if timeout.is_zero() || timeout > Duration::from_secs(MAX_TIMEOUT_SECS) {
            return Err(WatchdogConfigError(format!(
                "watchdog timeout must be > 0 and <= {MAX_TIMEOUT_SECS}s: {timeout:?}"
            )));
        }
        Ok(Self { interval, timeout, dump_dir })
    }

    pub fn interval(&self) -> Duration {
        self.interval
    }

    pub fn timeout(&self) -> Duration {
        self.timeout
    }

    pub fn dump_dir(&self) -> &Path {
        &self.dump_dir
    }
}

enum WatchdogEvent {
    Stop,
    Pong,
    RuntimeDropped,
}

struct ProbeAck {
    tx: mpsc::Sender<WatchdogEvent>,
    completed: bool,
}

impl ProbeAck {
    fn complete(&mut self) {
        self.completed = true;
        let _ = self.tx.send(WatchdogEvent::Pong);
    }
}

impl Drop for ProbeAck {
    fn drop(&mut self) {
        if !self.completed {
            let _ = self.tx.send(WatchdogEvent::RuntimeDropped);
        }
    }
}

pub struct WatchdogGuard {
    tx: Option<mpsc::Sender<WatchdogEvent>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl WatchdogGuard {
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(WatchdogEvent::Stop);
        }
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

fn abort_on_hang(_report: DiagnosticReport, rendered: String, dump_path: Option<PathBuf>) {
    dump::emit_stderr_bounded(dump_path.as_deref(), rendered, dump::STDERR_FLUSH_TIMEOUT);
    std::process::abort();
}

pub fn spawn(handle: tokio::runtime::Handle, config: WatchdogConfig) -> std::io::Result<WatchdogGuard> {
    spawn_with_handler(handle, config, true, abort_on_hang)
}

fn spawn_with_handler<F>(
    handle: tokio::runtime::Handle,
    config: WatchdogConfig,
    capture_external: bool,
    on_hang: F,
) -> std::io::Result<WatchdogGuard>
where
    F: FnOnce(DiagnosticReport, String, Option<PathBuf>) + Send + 'static,
{
    let (tx, rx) = mpsc::channel::<WatchdogEvent>();
    let worker_tx = tx.clone();
    let thread = std::thread::Builder::new()
        .name("vally-watchdog".to_owned())
        .spawn(move || {
            run_watchdog_loop(handle, config, capture_external, worker_tx, rx, on_hang);
        })?;
    Ok(WatchdogGuard { tx: Some(tx), thread: Some(thread) })
}

fn run_watchdog_loop<F>(
    handle: tokio::runtime::Handle,
    config: WatchdogConfig,
    capture_external: bool,
    tx: mpsc::Sender<WatchdogEvent>,
    rx: mpsc::Receiver<WatchdogEvent>,
    on_hang: F,
) where
    F: FnOnce(DiagnosticReport, String, Option<PathBuf>),
{
    let mut probe_seq: u64 = 0;
    loop {
        match rx.try_recv() {
            Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::TryRecvError::Disconnected) => return,
            Ok(WatchdogEvent::Pong) | Err(mpsc::TryRecvError::Empty) => {}
        }
        probe_seq = probe_seq.saturating_add(1);
        let mut ack = ProbeAck { tx: tx.clone(), completed: false };
        let _task = handle.spawn(async move {
            ack.complete();
        });
        match rx.recv_timeout(config.timeout()) {
            Ok(WatchdogEvent::Pong) => match rx.recv_timeout(config.interval()) {
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Ok(WatchdogEvent::Pong) => {}
            },
            Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let report = report::collect_report(&handle, probe_seq, config.timeout(), capture_external);
                let rendered = report::render_report(&report);
                let dump_path = dump::write_report_file(config.dump_dir(), &report, &rendered);
                on_hang(report, rendered, dump_path);
                return;
            }
        }
    }
}
