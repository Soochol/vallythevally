use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use tokio::runtime::Handle;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

pub const FEED_RESTART_DELAY: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ModuleName {
    Edge,
    Feed,
    Account,
}

impl fmt::Display for ModuleName {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            ModuleName::Edge => "edge",
            ModuleName::Feed => "feed",
            ModuleName::Account => "account",
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnEnd {
    RestartAfter(Duration),
    EndProcess,
}

#[derive(Clone)]
pub struct Stop(watch::Receiver<bool>);

impl Stop {
    pub fn channel() -> (watch::Sender<bool>, Stop) {
        let (sender, receiver) = watch::channel(false);
        (sender, Stop(receiver))
    }

    pub fn is_requested(&self) -> bool {
        *self.0.borrow()
    }

    pub async fn requested(mut self) {
        let _ = self.0.wait_for(|stop| *stop).await;
    }
}

pub type ModuleFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'static>>;
pub type Start = Box<dyn FnMut(Stop) -> ModuleFuture + Send>;

pub struct Module {
    name: ModuleName,
    runtime: Handle,
    on_end: OnEnd,
    start: Start,
    restarts: Arc<AtomicU32>,
}

impl Module {
    pub fn new(name: ModuleName, runtime: Handle, on_end: OnEnd, start: Start) -> Module {
        Module { name, runtime, on_end, start, restarts: Arc::default() }
    }

    pub fn restarts(&self) -> Arc<AtomicU32> {
        self.restarts.clone()
    }
}

struct AbortOnDrop<T>(JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) fn panic_text(payload: Box<dyn std::any::Any + Send>) -> String {
    let text = payload.downcast_ref::<&str>().map(|text| (*text).to_owned()).or_else(|| payload.downcast_ref::<String>().cloned()).unwrap_or_else(|| "알 수 없는 패닉".to_owned());
    format!("패닉: {text}")
}

fn why_it_ended(outcome: Result<Result<(), String>, tokio::task::JoinError>) -> String {
    match outcome {
        Ok(Ok(())) => "스스로 끝났다".to_owned(),
        Ok(Err(message)) => message,
        Err(error) if error.is_panic() => panic_text(error.into_panic()),
        Err(_) => "작업이 취소됐다".to_owned(),
    }
}

async fn keep(mut module: Module, stop: Stop, ended: mpsc::UnboundedSender<(ModuleName, String)>) {
    loop {
        let mut attempt = AbortOnDrop(module.runtime.spawn((module.start)(stop.clone())));
        let reason = why_it_ended((&mut attempt.0).await);
        if stop.is_requested() {
            return;
        }
        match module.on_end {
            OnEnd::EndProcess => {
                let _ = ended.send((module.name, reason));
                return;
            }
            OnEnd::RestartAfter(delay) => {
                tracing::error!(module = %module.name, %reason, restart_in_ms = delay.as_millis() as u64, "모듈이 끝나 다시 띄운다");
                tokio::select! {
                    () = tokio::time::sleep(delay) => {}
                    () = stop.clone().requested() => return,
                }
                module.restarts.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}

struct Running {
    name: ModuleName,
    stop: watch::Sender<bool>,
    keeper: JoinHandle<()>,
}

pub async fn supervise(mut modules: Vec<Module>, shutdown: impl Future<Output = ()>, grace: Duration) -> Result<(), String> {
    modules.sort_by_key(|module| module.name);
    let (ended_sender, mut ended) = mpsc::unbounded_channel();
    let mut running = Vec::new();
    for module in modules {
        let (stop_sender, stop) = Stop::channel();
        let name = module.name;
        let keeper = tokio::spawn(keep(module, stop, ended_sender.clone()));
        running.push(Running { name, stop: stop_sender, keeper });
    }
    tokio::pin!(shutdown);
    let failure = tokio::select! {
        () = &mut shutdown => None,
        Some((name, reason)) = ended.recv() => Some(format!("{name} 모듈이 끝났다: {reason}")),
    };
    for mut module in running {
        let _ = module.stop.send(true);
        if tokio::time::timeout(grace, &mut module.keeper).await.is_err() {
            tracing::warn!(module = %module.name, grace_ms = grace.as_millis() as u64, "멈추라는 요청에 제때 끝나지 않아 끊는다");
            module.keeper.abort();
        }
    }
    failure.map_or(Ok(()), Err)
}
