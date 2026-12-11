use std::process::ExitCode;
use std::sync::Arc;

use contract::serving::ServingPorts;

use super::modules::assemble;
use super::runtime::Runtimes;
use super::settings::Assembly;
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

fn serve() -> ExitCode {
    init_tracing();
    let assembly = match Assembly::from_env() {
        Ok(assembly) => Arc::new(assembly),
        Err(message) => {
            eprintln!("tikk-server: {message}");
            return ExitCode::FAILURE;
        }
    };
    let runtimes = match Runtimes::build(&assembly.server) {
        Ok(runtimes) => runtimes,
        Err(message) => {
            eprintln!("tikk-server: {message}");
            return ExitCode::FAILURE;
        }
    };
    let grace = assembly.server.stop_grace;
    let result = runtimes.serve.block_on(async {
        let modules = assemble(assembly, &runtimes, ServingPorts::default()).await?;
        supervise(modules, service_env::shutdown_signal(), grace).await
    });
    runtimes.serve.shutdown_background();
    runtimes.feed.shutdown_background();
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("tikk-server: {message}");
            ExitCode::FAILURE
        }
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
