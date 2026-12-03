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
    RuntimePong(u64),
    HubPong(u64),
    HubClosed(u64),
    RuntimeDropped,
}

enum ProbeOutcome {
    Ok,
    Stop,
    Hung(HangTarget),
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

fn wait_for_probe(
    rx: &mpsc::Receiver<WatchdogEvent>,
    probe_seq: u64,
    expect_hub: bool,
    timeout: Duration,
) -> ProbeOutcome {
    let deadline = Instant::now() + timeout;
    let mut runtime_ok = false;
    let mut hub_closed = false;
    loop {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return ProbeOutcome::Hung(classify_hang(runtime_ok, hub_closed));
        };
        match rx.recv_timeout(remaining) {
            Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return ProbeOutcome::Stop;
            }
            Ok(WatchdogEvent::RuntimePong(seq)) if seq == probe_seq => {
                runtime_ok = true;
                if !expect_hub {
                    return ProbeOutcome::Ok;
                }
            }
            Ok(WatchdogEvent::HubPong(seq)) if seq == probe_seq => {
                return ProbeOutcome::Ok;
            }
            Ok(WatchdogEvent::HubClosed(seq)) if seq == probe_seq => {
                runtime_ok = true;
                hub_closed = true;
            }
            Ok(_) => {}
            Err(mpsc::RecvTimeoutError::Timeout) => {
                return ProbeOutcome::Hung(classify_hang(runtime_ok, hub_closed));
            }
        }
    }
}

fn classify_hang(runtime_ok: bool, hub_closed: bool) -> HangTarget {
    if !runtime_ok {
        HangTarget::Runtime
    } else if hub_closed {
        HangTarget::MarketHubClosed
    } else {
        HangTarget::MarketHub
    }
}

fn wait_interval(rx: &mpsc::Receiver<WatchdogEvent>, interval: Duration) -> bool {
    let wake_at = Instant::now() + interval;
    loop {
        let Some(remaining) = wake_at.checked_duration_since(Instant::now()) else {
            return true;
        };
        match rx.recv_timeout(remaining) {
            Err(mpsc::RecvTimeoutError::Timeout) => return true,
            Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return false;
            }
            Ok(WatchdogEvent::RuntimePong(_) | WatchdogEvent::HubPong(_) | WatchdogEvent::HubClosed(_)) => {}
        }
    }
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
    let mut probe_seq: u64 = 0;
    loop {
        loop {
            match rx.try_recv() {
                Ok(WatchdogEvent::Stop | WatchdogEvent::RuntimeDropped) | Err(mpsc::TryRecvError::Disconnected) => return,
                Ok(WatchdogEvent::RuntimePong(_) | WatchdogEvent::HubPong(_) | WatchdogEvent::HubClosed(_)) => {}
                Err(mpsc::TryRecvError::Empty) => break,
            }
        }
        probe_seq = probe_seq.saturating_add(1);
        let mut ack = ProbeAck { tx: tx.clone(), completed: false };
        let probe_tx = tx.clone();
        let hub_probe_call = hub_probe.clone();
        let expect_hub = hub_probe_call.is_some();
        let task = handle.spawn(async move {
            match hub_probe_call {
                None => ack.complete(WatchdogEvent::RuntimePong(probe_seq)),
                Some(hub_probe) => {
                    let _ = probe_tx.send(WatchdogEvent::RuntimePong(probe_seq));
                    if hub_probe().await {
                        ack.complete(WatchdogEvent::HubPong(probe_seq));
                    } else {
                        let _ = probe_tx.send(WatchdogEvent::HubClosed(probe_seq));
                        std::future::pending::<()>().await;
                    }
                }
            }
        });
        match wait_for_probe(&rx, probe_seq, expect_hub, config.timeout()) {
            ProbeOutcome::Ok => {
                if !wait_interval(&rx, config.interval()) {
                    return;
                }
            }
            ProbeOutcome::Stop => {
                task.abort();
                return;
            }
            ProbeOutcome::Hung(hang_target) => {
                let report = report::collect_report(&handle, probe_seq, config.timeout(), hang_target, capture_external);
                task.abort();
                let rendered = report::render_report(&report);
                let dump_path = dump::write_report_file(config.dump_dir(), &report, &rendered);
                on_hang(report, rendered, dump_path);
                return;
            }
        }
    }
}
