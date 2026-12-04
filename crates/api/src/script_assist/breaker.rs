use server::script_assist::provider::{Provider, ProviderFailure, Reply};
use futures_util::future::BoxFuture;
use serde_json::Value;
use std::sync::{Arc, Mutex};

pub const DEFAULT_FAILURES: u32 = 3;
pub const DEFAULT_COOLDOWN_SECS: i64 = 30;
const FATAL_COOLDOWN_FACTOR: i64 = 10;
const LONGEST_COOLDOWN_SECS: i64 = 300;

#[derive(Default)]
struct Run {
    consecutive: u32,
    open_until_secs: Option<i64>,
}

pub struct Breaker {
    failures: u32,
    cooldown_secs: i64,
    now_secs: Arc<dyn Fn() -> i64 + Send + Sync>,
    run: Mutex<Run>,
}

fn trips(failure: &ProviderFailure) -> bool {
    match failure {
        ProviderFailure::Unreachable | ProviderFailure::TimedOut => true,
        ProviderFailure::Rejected { status, .. } => *status == 429 || *status >= 500 || matches!(*status, 401 | 403),
        ProviderFailure::Malformed => false,
    }
}

fn fatal(failure: &ProviderFailure) -> bool {
    matches!(failure, ProviderFailure::Rejected { status: 401 | 403, .. })
}

impl Breaker {
    pub fn new(failures: u32, cooldown_secs: i64, now_secs: Arc<dyn Fn() -> i64 + Send + Sync>) -> Breaker {
        Breaker { failures, cooldown_secs, now_secs, run: Mutex::new(Run::default()) }
    }

    fn run(&self) -> std::sync::MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn paused_until_secs(&self) -> Option<i64> {
        let now = (self.now_secs)();
        self.run().open_until_secs.filter(|&until| until > now)
    }

    pub fn succeeded(&self) {
        *self.run() = Run::default();
    }

    pub fn failed(&self, failure: &ProviderFailure) {
        if !trips(failure) {
            return;
        }
        let now = (self.now_secs)();
        let mut run = self.run();
        run.consecutive = run.consecutive.saturating_add(1);
        if !fatal(failure) && run.consecutive < self.failures {
            return;
        }
        let asked = match failure {
            ProviderFailure::Rejected { retry_after_secs: Some(secs), .. } => i64::try_from(*secs).unwrap_or(LONGEST_COOLDOWN_SECS),
            _ => 0,
        };
        let base = if fatal(failure) { self.cooldown_secs.saturating_mul(FATAL_COOLDOWN_FACTOR) } else { self.cooldown_secs };
        run.open_until_secs = Some(now + base.max(asked).min(LONGEST_COOLDOWN_SECS));
    }
}

pub struct Guarded {
    inner: Arc<dyn Provider>,
    breaker: Arc<Breaker>,
}

impl Guarded {
    pub fn new(inner: Arc<dyn Provider>, breaker: Arc<Breaker>) -> Guarded {
        Guarded { inner, breaker }
    }
}

impl Provider for Guarded {
    fn ask<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(async move {
            let reply = self.inner.ask(body).await;
            match &reply {
                Ok(_) => self.breaker.succeeded(),
                Err(failure) => self.breaker.failed(failure),
            }
            reply
        })
    }
}
