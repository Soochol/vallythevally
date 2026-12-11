use std::process::ExitCode;

use contract::serving::ServingPorts;
use feed_hub::node::{ENV_PREFIX, NodeSettings};

async fn run() -> Result<(), String> {
    let settings = NodeSettings::from_values(&service_env::load_values("TIKK_FEED_ENV_FILE", ENV_PREFIX)?).map_err(|error| error.to_string())?;
    feed_hub::node::run(settings, ServingPorts::default(), service_env::shutdown_signal()).await
}

fn main() -> ExitCode {
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_env("TIKK_FEED_LOG").unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))).init();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("런타임을 만들지 못했다: {error}");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(run()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            tracing::error!("{message}");
            ExitCode::FAILURE
        }
    }
}
