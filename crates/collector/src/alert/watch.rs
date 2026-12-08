use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use crate::args::{ArgSpec, Arguments};
use crate::collect::config::{Variables, process_variables};
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::financials::config::official_or_loopback;
use crate::supervise::status_command::{ask, socket_path};
use crate::supervise::{DaemonStatus, Reply, ReplyBody};
use server::clock::Clock;
use server::collector::telegram::DEFAULT_API;
use tokio::sync::watch;

use super::deliver::{AlertDeliverer, DELIVERY_TIMEOUT, ScriptDeliverer, spawn_delivery};
use super::rules::{AlertThresholds, DEFAULT_HALT_RATIO, DEFAULT_HALT_SECS, OpsAlertEvaluator, SessionSnapshot};

const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);
const MIN_TICK_SECS: u64 = 10;
const DEFAULT_TICK_SECS: u64 = 15;
const DEFAULT_TEST_MESSAGE: &str = "[수집기] 운영 알림 시험 발송입니다";

pub const TEST_SPEC: ArgSpec = ArgSpec {
    value_options: &["sender", "telegram", "telegram-api", "message"],
    flag_options: &[],
};

pub const WATCH_SPEC: ArgSpec = ArgSpec {
    value_options: &["socket", "state", "sender", "telegram", "telegram-api", "tick-secs", "halt-secs", "halt-ratio", "upstream"],
    flag_options: &[],
};

fn usage_error(subcommand: &str, message: impl std::fmt::Display) -> ExitCode {
    eprintln!("alert {subcommand}: {message}");
    ExitCode::from(2)
}

fn failure(subcommand: &str, message: impl std::fmt::Display) -> ExitCode {
    eprintln!("alert {subcommand}: {message}");
    ExitCode::FAILURE
}

fn build_deliverer(arguments: &Arguments, process: &Variables) -> Result<ScriptDeliverer, String> {
    let script_path = match arguments.value("sender") {
        Some(path) => PathBuf::from(path),
        None => ScriptDeliverer::default_script_path(process.get("HOME").map(String::as_str)),
    };
    let telegram_file = arguments.value("telegram").map(PathBuf::from);
    let telegram_api = match arguments.value("telegram-api") {
        Some(raw) => Some(official_or_loopback("telegram-api", Some(raw), DEFAULT_API)?),
        None => None,
    };
    Ok(ScriptDeliverer { script_path, telegram_file, telegram_api, timeout: DELIVERY_TIMEOUT })
}

fn read_daemon_status(socket: &Path) -> Option<DaemonStatus> {
    match ask(socket) {
        Ok(Reply { body: ReplyBody::Status { status, .. }, .. }) => Some(*status),
        _ => None,
    }
}

pub fn run_test(raw_arguments: &[String]) -> ExitCode {
    run_test_with_env(raw_arguments, &process_variables())
}

pub fn run_test_with_env(raw_arguments: &[String], process: &Variables) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &TEST_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => return usage_error("test", error),
    };
    let deliverer = match build_deliverer(&arguments, process) {
        Ok(deliverer) => deliverer,
        Err(error) => return usage_error("test", error),
    };
    let message = arguments.value("message").unwrap_or(DEFAULT_TEST_MESSAGE).to_owned();
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return failure("test", format_args!("실행 환경을 만들지 못했습니다: {error}")),
    };
    match runtime.block_on(deliverer.send(&message)) {
        Ok(()) => {
            println!("운영 알림 시험 발송을 마쳤습니다");
            ExitCode::SUCCESS
        }
        Err(error) => failure("test", error),
    }
}

pub fn run_watch(raw_arguments: &[String]) -> ExitCode {
    let process = process_variables();
    let arguments = match Arguments::parse(raw_arguments, &WATCH_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => return usage_error("watch", error),
    };
    let socket = match socket_path(&arguments, &process) {
        Ok(path) => path,
        Err(error) => return usage_error("watch", error),
    };
    let deliverer = match build_deliverer(&arguments, &process) {
        Ok(deliverer) => Arc::new(deliverer),
        Err(error) => return usage_error("watch", error),
    };
    let tick_secs = match arguments.value("tick-secs") {
        None => DEFAULT_TICK_SECS,
        Some(raw) => match raw.parse::<u64>() {
            Ok(secs) if secs >= MIN_TICK_SECS => secs,
            _ => return usage_error("watch", format!("--tick-secs는 {MIN_TICK_SECS} 이상의 정수입니다: {raw}")),
        },
    };
    let halt_duration_secs = match arguments.value("halt-secs") {
        None => DEFAULT_HALT_SECS,
        Some(raw) => match raw.parse::<i64>() {
            Ok(secs) if secs >= 10 => secs,
            _ => return usage_error("watch", format!("--halt-secs는 10 이상의 정수입니다: {raw}")),
        },
    };
    let halt_ratio = match arguments.value("halt-ratio") {
        None => DEFAULT_HALT_RATIO,
        Some(raw) => match raw.parse::<f64>() {
            Ok(ratio) if ratio.is_finite() && ratio > 0.0 && ratio <= 1.0 => ratio,
            _ => return usage_error("watch", format!("--halt-ratio는 0 초과 1.0 이하의 실수입니다: {raw}")),
        },
    };
    let emit_upstream = match arguments.value("upstream") {
        None | Some("on") => true,
        Some("off") => false,
        Some(other) => return usage_error("watch", format!("--upstream은 on이나 off입니다: {other}")),
    };

    init_logging();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return failure("watch", format_args!("실행 환경을 만들지 못했습니다: {error}")),
    };
    let thresholds = AlertThresholds { halt_duration_secs, halt_ratio, emit_upstream };
    let code = runtime.block_on(async move {
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(forward_termination_signals(stop));
        watch_loop(
            Clock::system(),
            Duration::from_secs(tick_secs),
            thresholds,
            move || {
                let path = socket.clone();
                Box::pin(async move {
                    tokio::task::spawn_blocking(move || read_daemon_status(&path))
                        .await
                        .ok()
                        .flatten()
                        .map(|status| SessionSnapshot::from_daemon_status(&status))
                })
            },
            deliverer,
            stopped,
        )
        .await;
        ExitCode::SUCCESS
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    code
}

pub async fn watch_loop<F>(
    clock: Clock,
    tick: Duration,
    thresholds: AlertThresholds,
    mut poll_snapshot: F,
    deliverer: Arc<dyn AlertDeliverer>,
    mut stopped: watch::Receiver<bool>,
) where
    F: FnMut() -> std::pin::Pin<Box<dyn std::future::Future<Output = Option<SessionSnapshot>> + Send>>,
{
    let mut evaluator = OpsAlertEvaluator::new(thresholds);
    loop {
        if *stopped.borrow() {
            return;
        }
        if let Some(snapshot) = poll_snapshot().await {
            let now = clock.now();
            for alert in evaluator.evaluate(now, &snapshot) {
                let text = alert.format_message(now);
                spawn_delivery(deliverer.clone(), text, DELIVERY_TIMEOUT);
            }
        }
        let next_tick = clock.now().plus_secs(tick.as_secs().max(1) as i64);
        tokio::select! {
            _ = stopped.wait_for(|stop| *stop) => return,
            _ = clock.sleep_until(next_tick) => {}
        }
    }
}
