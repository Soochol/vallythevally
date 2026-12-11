mod cli;
mod handover;
mod modules;
mod notify;
mod readiness;
mod runtime;
mod settings;
mod status;
mod supervisor;

pub use cli::entry;
pub use handover::{ACCOUNT_SOCKET, EDGE_SOCKET, FEED_SOCKET, Inherited, SOCKET_NAMES, acquire, into_tokio, parse_activation};
pub use modules::{Assembled, EdgeContext, assemble};
pub use notify::Notifier;
pub use readiness::wait_until_answering;
pub use runtime::{FEED_THREAD_NAME, Runtimes, SERVE_THREAD_NAME};
pub use settings::{Assembly, Binds, DEFAULT_BLOCKING_THREADS, DEFAULT_FEED_THREADS, DEFAULT_READY_TIMEOUT, DEFAULT_STATUS_INTERVAL, DEFAULT_STOP_GRACE, ServerSettings, Switch};
pub use status::{LAG_PROBE_PERIOD, LagHistogram, LagSummary, RuntimeLoad, ServerStatus, StatusSampler, read_rss_kib, spawn_status};
pub use supervisor::{FEED_RESTART_DELAY, Module, ModuleFuture, ModuleName, OnEnd, Start, Stop, supervise};
