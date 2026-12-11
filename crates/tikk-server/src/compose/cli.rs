use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use contract::serving::ServingPorts;

use super::handover::Inherited;
use super::modules::assemble;
use super::notify::Notifier;
use super::readiness::wait_until_answering;
use super::runtime::Runtimes;
use super::settings::{Assembly, Binds};
use super::status::spawn_status;
use super::supervisor::supervise;

fn init_tracing() {
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_env("TIKK_SERVER_LOG").unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))).init();
}

fn describe(assembly: &Assembly) -> String {
    let binds = assembly.binds();
    let on = |bind: Option<std::net::SocketAddr>| bind.map_or_else(|| "끔".to_owned(), |bind| bind.to_string());
    format!("설정 정상: api {}, feed {}, edge {}", binds.account, on(binds.feed), on(binds.edge))
}

fn check_config() -> ExitCode {
    match Assembly::from_env() {
        Ok(assembly) => {
            println!("{}", describe(&assembly));
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("tikk-server: {message}");
            ExitCode::FAILURE
        }
    }
}

fn fail(message: &str) -> ExitCode {
    eprintln!("tikk-server: {message}");
    ExitCode::FAILURE
}

async fn announce_ready(notifier: &Notifier, binds: Binds, timeout: Duration) -> Result<(), String> {
    for (name, bind) in [("api", Some(binds.account)), ("feed", binds.feed), ("edge", binds.edge)] {
        if let Some(bind) = bind {
            wait_until_answering(name, bind, timeout).await?;
        }
    }
    tracing::info!("모든 모듈이 응답한다");
    notifier.ready("모든 모듈이 응답한다");
    Ok(())
}

fn serve() -> ExitCode {
    init_tracing();
    let inherited = match Inherited::from_env() {
        Ok(inherited) => inherited,
        Err(message) => return fail(&message),
    };
    let notifier = Notifier::from_env();
    let assembly = match Assembly::from_env() {
        Ok(assembly) => Arc::new(assembly),
        Err(message) => return fail(&message),
    };
    let runtimes = match Runtimes::build(&assembly.server) {
        Ok(runtimes) => runtimes,
        Err(message) => return fail(&message),
    };
    if !inherited.is_empty() {
        tracing::info!(sockets = ?inherited.names(), "systemd가 넘긴 소켓을 받았다");
    }
    let settings = assembly.server.clone();
    let binds = assembly.binds();
    let ports = ServingPorts::default();
    let result = runtimes.serve.block_on(async {
        let assembled = assemble(assembly, &runtimes, ports.clone(), inherited).await?;
        let _status = (!settings.status_interval.is_zero()).then(|| {
            let status_notifier = notifier.clone();
            spawn_status(runtimes.serve.handle(), runtimes.feed.handle(), ports, assembled.feed_restarts.clone(), settings.status_interval, move |status| {
                tracing::info!(%status, "상태");
                status_notifier.status(&status.to_string());
            })
        });
        let stopping = notifier.clone();
        let supervised = supervise(assembled.modules, async move {
            service_env::shutdown_signal().await;
            stopping.stopping();
        }, settings.stop_grace);
        tokio::pin!(supervised);
        tokio::select! {
            result = &mut supervised => return result,
            ready = announce_ready(&notifier, binds, settings.ready_timeout) => ready?,
        }
        supervised.await
    });
    runtimes.serve.shutdown_background();
    runtimes.feed.shutdown_background();
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => fail(&message),
    }
}

pub fn entry(mut args: impl Iterator<Item = String>) -> ExitCode {
    match (args.next().as_deref(), args.next()) {
        (None | Some("serve"), None) => serve(),
        (Some("check-config"), None) => check_config(),
        _ => {
            eprintln!("사용법: tikk-server [serve | check-config]");
            ExitCode::from(2)
        }
    }
}
