use api::settings::Settings;
use contract::serving::ServingPorts;
use std::process::ExitCode;

async fn run() -> Result<(), String> {
    let settings = Settings::from_values(&service_env::load_values("TIKK_API_ENV_FILE", "TIKK_API_")?).map_err(|error| error.to_string())?;
    api::serve::run(settings, ServingPorts::default(), service_env::shutdown_signal()).await
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_env("TIKK_API_LOG").unwrap_or_else(|_| "info".into()))
        .init();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("tikk-api: {message}");
            ExitCode::FAILURE
        }
    }
}
