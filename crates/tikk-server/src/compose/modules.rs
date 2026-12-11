use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::AtomicU32;

use contract::serving::ServingPorts;
use tokio::net::TcpListener;
use tokio::runtime::Handle;

use super::handover::{ACCOUNT_SOCKET, EDGE_SOCKET, FEED_SOCKET, Inherited, acquire};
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
    let on_thread = runtime.clone();
    Module::new(
        ModuleName::Account,
        runtime,
        OnEnd::EndProcess,
        Box::new(move |stop| -> ModuleFuture {
            let assembly = assembly.clone();
            let ports = ports.clone();
            on_own_thread("account", on_thread.clone(), move || async move { api::serve::run(assembly.account_settings()?, ports, stop.requested()).await })
        }),
    )
}

fn feed_module(assembly: Arc<Assembly>, runtimes: &Runtimes, ports: ServingPorts) -> Module {
    Module::new(
        ModuleName::Feed,
        runtimes.feed.handle().clone(),
        OnEnd::RestartAfter(FEED_RESTART_DELAY),
        Box::new(move |stop| -> ModuleFuture {
            let assembly = assembly.clone();
            let ports = ports.clone();
            Box::pin(async move { feed_hub::node::run(assembly.feed_settings()?, ports, stop.requested()).await })
        }),
    )
}

fn edge_module(assembly: &Assembly, runtimes: &Runtimes, listener: TcpListener) -> Module {
    let mut context = Some(EdgeContext { listener, account_bind: assembly.binds().account, values: assembly.server.edge_values.clone(), shutdown: Stop::channel().1 });
    Module::new(
        ModuleName::Edge,
        runtimes.serve.handle().clone(),
        OnEnd::EndProcess,
        Box::new(move |stop| -> ModuleFuture {
            let context = context.take().map(|context| EdgeContext { shutdown: stop, ..context });
            Box::pin(async move {
                match context {
                    Some(context) => crate::edge::run(context).await,
                    None => Err("edge 모듈은 다시 띄우지 않는다".to_owned()),
                }
            })
        }),
    )
}

pub struct Assembled {
    pub modules: Vec<Module>,
    pub feed_restarts: Arc<AtomicU32>,
}

fn refuse_unreceivable(inherited: &Inherited) -> Result<(), String> {
    for name in [ACCOUNT_SOCKET, FEED_SOCKET] {
        if inherited.names().contains(&name) {
            return Err(format!("인계 소켓 {name}을 받는 입구가 이 모듈에 아직 없다(리스너를 안에서 묶는다). 소켓 유닛에서 {name}를 빼거나 모듈에 리스너를 받는 진입점을 더한다"));
        }
    }
    Ok(())
}

pub async fn assemble(assembly: Arc<Assembly>, runtimes: &Runtimes, ports: ServingPorts, mut inherited: Inherited) -> Result<Assembled, String> {
    inherited.check_against(&assembly.binds())?;
    refuse_unreceivable(&inherited)?;
    let mut modules = vec![account_module(assembly.clone(), runtimes, ports.clone())];
    let mut feed_restarts = Arc::default();
    if assembly.server.feed.is_on() {
        let feed = feed_module(assembly.clone(), runtimes, ports);
        feed_restarts = feed.restarts();
        modules.push(feed);
    }
    if assembly.server.edge.is_on() {
        let listener = acquire(&mut inherited, EDGE_SOCKET, assembly.server.edge_bind).await?;
        modules.push(edge_module(&assembly, runtimes, listener));
    }
    Ok(Assembled { modules, feed_restarts })
}
