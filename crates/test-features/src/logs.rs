use std::sync::OnceLock;

use tracing::Dispatch;
use tracing::dispatcher::DefaultGuard;

pub fn set_default(subscriber: impl Into<Dispatch>) -> DefaultGuard {
    keep_log_points_open_to_every_thread();
    tracing::dispatcher::set_default(&subscriber.into())
}

pub fn with_default<T>(subscriber: impl Into<Dispatch>, run: impl FnOnce() -> T) -> T {
    let _guard = set_default(subscriber);
    run()
}

fn keep_log_points_open_to_every_thread() {
    static SECOND: OnceLock<Dispatch> = OnceLock::new();
    SECOND.get_or_init(|| Dispatch::new(tracing_subscriber::registry()));
}
