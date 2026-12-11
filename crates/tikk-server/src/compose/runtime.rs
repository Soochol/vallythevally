use tokio::runtime::{Builder, Runtime};

use super::settings::ServerSettings;

pub const SERVE_THREAD_NAME: &str = "serve";
pub const FEED_THREAD_NAME: &str = "feed";

pub struct Runtimes {
    pub serve: Runtime,
    pub feed: Runtime,
}

impl Runtimes {
    pub fn build(settings: &ServerSettings) -> Result<Runtimes, String> {
        let serve = Builder::new_multi_thread()
            .enable_all()
            .thread_name(SERVE_THREAD_NAME)
            .max_blocking_threads(settings.blocking_threads.get())
            .build()
            .map_err(|error| format!("서빙 런타임을 만들지 못했다: {error}"))?;
        let feed = Builder::new_multi_thread()
            .enable_all()
            .worker_threads(settings.feed_threads.get())
            .thread_name(FEED_THREAD_NAME)
            .build()
            .map_err(|error| format!("시세 런타임을 만들지 못했다: {error}"))?;
        Ok(Runtimes { serve, feed })
    }
}
