mod dump;
mod report;
#[cfg(test)]
mod tests;

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use futures::future::BoxFuture;

use self::report::{DiagnosticReport, HangTarget};
use crate::market::hub::HubHandle;

pub const DEFAULT_INTERVAL: Duration = Duration::from_secs(5);
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(20);
pub const MAX_INTERVAL_SECS: u64 = 3_600;
pub const MAX_TIMEOUT_SECS: u64 = 3_600;
pub const DEFAULT_DUMP_DIR_NAME: &str = "watchdog-dumps";
const MAX_RUNTIME_CONFIRM_TIMEOUT: Duration = Duration::from_millis(250);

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

type HubProbe = Arc<dyn Fn() -> BoxFuture<'static, bool> + Send + Sync>;

enum WatchdogEvent {
    Stop,
    ProbeOk,
    HubClosed,
    RuntimeAlive,
    RuntimeDropped,
}

enum RuntimeConfirm {
    Alive { hub_closed: bool },
    Wedged,
    Stopped,
}

struct ProbeAck {
    tx: mpsc::Sender<WatchdogEvent>,
    completed: bool,
}

impl ProbeAck {
    fn complete(&mut self, event: WatchdogEvent) {
        self.completed = true;
        let _ = self.tx.send(event);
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

pub fn spawn(handle: tokio::runtime::Handle, config: WatchdogConfig, hub: HubHandle) -> std::io::Result<WatchdogGuard> {
    let hub_probe: HubProbe = Arc::new(move || {
        let hub = hub.clone();
        Box::pin(async move { hub.ping().await })
    });
    spawn_with_handler(handle, config, Some(hub_probe), true, abort_on_hang)
}

fn spawn_with_handler<F>(
    handle: tokio::runtime::Handle,
    config: WatchdogConfig,
    hub_probe: Option<HubProbe>,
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
            run_watchdog_loop(handle, config, hub_probe, capture_external, worker_tx, rx, on_hang);
        })?;
    Ok(WatchdogGuard { tx: Some(tx), thread: Some(thread) })
}

fn confirm_runtime_alive(
    handle: &tokio::runtime::Handle,
    tx: &mpsc::Sender<WatchdogEvent>,
    rx: &mpsc::Receiver<WatchdogEvent>,
    timeout: Duration,
    mut hub_closed: bool,
) -> RuntimeConfirm {
    let mut confirm_ack = ProbeAck { tx: tx.clone(), completed: false };
    let confirm_task = handle.spawn(async move {
        confirm_ack.complete(WatchdogEvent::RuntimeAlive);
    });
    let deadline = Instant::now() + timeout;
    let outcome = loop {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            break RuntimeConfirm::Wedged;
        };
        match rx.recv_timeout(remaining) {
            Ok(WatchdogEvent::RuntimeAlive) => break RuntimeConfirm::Alive { hub_closed },
            Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                break RuntimeConfirm::Stopped;
            }
            Ok(WatchdogEvent::HubClosed) => {
                hub_closed = true;
            }
            Ok(WatchdogEvent::ProbeOk) => {}
            Err(mpsc::RecvTimeoutError::Timeout) => break RuntimeConfirm::Wedged,
        }
    };
    confirm_task.abort();
    outcome
}

fn run_watchdog_loop<F>(
    handle: tokio::runtime::Handle,
    config: WatchdogConfig,
    hub_probe: Option<HubProbe>,
    capture_external: bool,
    tx: mpsc::Sender<WatchdogEvent>,
    rx: mpsc::Receiver<WatchdogEvent>,
    on_hang: F,
) where
    F: FnOnce(DiagnosticReport, String, Option<PathBuf>),
{
    let confirm_timeout = config.timeout().min(MAX_RUNTIME_CONFIRM_TIMEOUT);
    let mut probe_seq: u64 = 0;
    loop {
        probe_seq = probe_seq.saturating_add(1);
        let mut ack = ProbeAck { tx: tx.clone(), completed: false };
        let hub_probe_call = hub_probe.clone();
        let has_hub = hub_probe_call.is_some();
        let task = handle.spawn(async move {
            match hub_probe_call {
                None => ack.complete(WatchdogEvent::ProbeOk),
                Some(hub_probe) => {
                    if hub_probe().await {
                        ack.complete(WatchdogEvent::ProbeOk);
                    } else {
                        ack.complete(WatchdogEvent::HubClosed);
                    }
                }
            }
        });
        let hang_target = match rx.recv_timeout(config.timeout()) {
            Ok(WatchdogEvent::ProbeOk) => match rx.recv_timeout(config.interval()) {
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Ok(WatchdogEvent::ProbeOk | WatchdogEvent::HubClosed | WatchdogEvent::RuntimeAlive) => continue,
            },
            Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                task.abort();
                return;
            }
            Ok(WatchdogEvent::HubClosed) => match confirm_runtime_alive(&handle, &tx, &rx, confirm_timeout, true) {
                RuntimeConfirm::Alive { .. } => HangTarget::MarketHubClosed,
                RuntimeConfirm::Wedged => HangTarget::Runtime,
                RuntimeConfirm::Stopped => {
                    task.abort();
                    return;
                }
            },
            Err(mpsc::RecvTimeoutError::Timeout) if !has_hub => HangTarget::Runtime,
            Err(mpsc::RecvTimeoutError::Timeout) => match confirm_runtime_alive(&handle, &tx, &rx, confirm_timeout, false) {
                RuntimeConfirm::Alive { hub_closed: true } => HangTarget::MarketHubClosed,
                RuntimeConfirm::Alive { hub_closed: false } => HangTarget::MarketHub,
                RuntimeConfirm::Wedged => HangTarget::Runtime,
                RuntimeConfirm::Stopped => {
                    task.abort();
                    return;
                }
            },
            Ok(WatchdogEvent::RuntimeAlive) => continue,
        };
        let report = report::collect_report(&handle, probe_seq, config.timeout(), hang_target, capture_external);
        task.abort();
        let rendered = report::render_report(&report);
        let dump_path = dump::write_report_file(config.dump_dir(), &report, &rendered);
        on_hang(report, rendered, dump_path);
        return;
    }
}
