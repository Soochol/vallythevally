use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::Arc;

use contract::serving::ServingPorts;
use tokio::net::TcpListener;
use tokio::runtime::Handle;

use super::runtime::Runtimes;
use super::settings::Assembly;
use super::supervisor::{FEED_RESTART_DELAY, Module, ModuleFuture, ModuleName, OnEnd, Stop, panic_text};

pub struct EdgeContext {
    pub listener: TcpListener,
    pub account_bind: SocketAddr,
    pub values: HashMap<String, String>,
    pub shutdown: Stop,
}

fn on_own_thread<F: Future<Output = Result<(), String>>>(name: &'static str, runtime: Handle, work: impl FnOnce() -> F + Send + 'static) -> ModuleFuture {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let spawned = std::thread::Builder::new().name(name.to_owned()).spawn(move || {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| runtime.block_on(work())));
        let _ = sender.send(outcome.unwrap_or_else(|payload| Err(panic_text(payload))));
    });
    Box::pin(async move {
        spawned.map_err(|error| format!("{name} 스레드를 만들지 못했다: {error}"))?;
        receiver.await.unwrap_or_else(|_| Err(format!("{name} 스레드가 결과 없이 끝났다")))
    })
}

fn account_module(assembly: Arc<Assembly>, runtimes: &Runtimes, ports: ServingPorts) -> Module {
    let runtime = runtimes.serve.handle().clone();
    Module {
        name: ModuleName::Account,
        runtime: runtime.clone(),
        on_end: OnEnd::EndProcess,
        start: Box::new(move |stop| -> ModuleFuture {
            let assembly = assembly.clone();
            let ports = ports.clone();
            on_own_thread("account", runtime.clone(), move || async move { api::serve::run(assembly.account_settings()?, ports, stop.requested()).await })
        }),
    }
}

fn feed_module(assembly: Arc<Assembly>, runtimes: &Runtimes, ports: ServingPorts) -> Module {
    Module {
        name: ModuleName::Feed,
        runtime: runtimes.feed.handle().clone(),
        on_end: OnEnd::RestartAfter(FEED_RESTART_DELAY),
        start: Box::new(move |stop| -> ModuleFuture {
            let assembly = assembly.clone();
            let ports = ports.clone();
            Box::pin(async move { feed_hub::node::run(assembly.feed_settings()?, ports, stop.requested()).await })
        }),
    }
}

async fn edge_module(assembly: Arc<Assembly>, runtimes: &Runtimes) -> Result<Module, String> {
    let bind = assembly.server.edge_bind;
    let listener = TcpListener::bind(bind).await.map_err(|error| format!("{bind}에 묶지 못했다: {error}"))?;
    let mut context = Some(EdgeContext { listener, account_bind: assembly.binds().account, values: assembly.server.edge_values.clone(), shutdown: Stop::channel().1 });
    Ok(Module {
        name: ModuleName::Edge,
        runtime: runtimes.serve.handle().clone(),
        on_end: OnEnd::EndProcess,
        start: Box::new(move |stop| -> ModuleFuture {
            let context = context.take().map(|context| EdgeContext { shutdown: stop, ..context });
            Box::pin(async move {
                match context {
                    Some(context) => crate::edge::run(context).await,
                    None => Err("edge 모듈은 다시 띄우지 않는다".to_owned()),
                }
            })
        }),
    })
}

pub async fn assemble(assembly: Arc<Assembly>, runtimes: &Runtimes, ports: ServingPorts) -> Result<Vec<Module>, String> {
    let mut modules = vec![account_module(assembly.clone(), runtimes, ports.clone())];
    if assembly.server.feed.is_on() {
        modules.push(feed_module(assembly.clone(), runtimes, ports));
    }
    if assembly.server.edge.is_on() {
        modules.push(edge_module(assembly, runtimes).await?);
    }
    Ok(modules)
}
