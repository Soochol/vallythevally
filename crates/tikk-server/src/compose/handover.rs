use std::collections::HashMap;
use std::net::{SocketAddr, TcpListener as StdListener};

use tokio::net::TcpListener;

use super::settings::Binds;

pub const ACCOUNT_SOCKET: &str = "account";
pub const FEED_SOCKET: &str = "feed";
pub const EDGE_SOCKET: &str = "edge";
pub const SOCKET_NAMES: [&str; 3] = [ACCOUNT_SOCKET, FEED_SOCKET, EDGE_SOCKET];

pub fn parse_activation(own_pid: u32, listen_pid: Option<&str>, listen_fds: Option<&str>, listen_names: Option<&str>) -> Result<Vec<String>, String> {
    let Some(count) = listen_fds.map(str::trim).filter(|value| !value.is_empty()) else { return Ok(Vec::new()) };
    let count: usize = count.parse().map_err(|_| "LISTEN_FDS를 읽을 수 없다".to_owned())?;
    let addressed_to_us = match listen_pid.map(str::trim).filter(|value| !value.is_empty()) {
        None => true,
        Some(pid) => pid.parse::<u32>().map_err(|_| "LISTEN_PID를 읽을 수 없다".to_owned())? == own_pid,
    };
    if count == 0 || !addressed_to_us {
        return Ok(Vec::new());
    }
    let names: Vec<String> = listen_names.map(|names| names.split(':').map(str::to_owned).collect()).ok_or_else(|| "LISTEN_FDNAMES가 없다. 소켓 유닛마다 FileDescriptorName=을 준다".to_owned())?;
    if names.len() != count {
        return Err(format!("LISTEN_FDS는 {count}개인데 LISTEN_FDNAMES는 {}개다", names.len()));
    }
    for (index, name) in names.iter().enumerate() {
        if !SOCKET_NAMES.contains(&name.as_str()) {
            return Err(format!("인계 소켓 이름 {name:?}을 모른다(쓸 수 있는 이름: {})", SOCKET_NAMES.join(", ")));
        }
        if names[..index].contains(name) {
            return Err(format!("인계 소켓 이름 {name}이 둘 이상이다"));
        }
    }
    Ok(names)
}

#[derive(Default)]
pub struct Inherited {
    sockets: HashMap<String, StdListener>,
}

impl Inherited {
    pub fn none() -> Inherited {
        Inherited::default()
    }

    pub fn from_sockets(sockets: Vec<(String, StdListener)>) -> Result<Inherited, String> {
        let names: Vec<&str> = sockets.iter().map(|(name, _)| name.as_str()).collect();
        parse_activation(0, None, Some(&sockets.len().to_string()), Some(&names.join(":")))?;
        Ok(Inherited { sockets: sockets.into_iter().collect() })
    }

    pub fn from_env() -> Result<Inherited, String> {
        let var = |name: &str| std::env::var(name).ok();
        let names = parse_activation(std::process::id(), var("LISTEN_PID").as_deref(), var("LISTEN_FDS").as_deref(), var("LISTEN_FDNAMES").as_deref())?;
        if names.is_empty() {
            return Ok(Inherited::none());
        }
        let mut fds = listenfd::ListenFd::from_env();
        let mut sockets = Vec::new();
        for (index, name) in names.into_iter().enumerate() {
            let listener = fds.take_tcp_listener(index).map_err(|error| format!("인계 소켓 {name}를 TCP 리스너로 받지 못했다: {error}"))?.ok_or_else(|| format!("인계 소켓 {name}가 이미 쓰였다"))?;
            sockets.push((name, listener));
        }
        Inherited::from_sockets(sockets)
    }

    pub fn names(&self) -> Vec<&str> {
        let mut names: Vec<&str> = self.sockets.keys().map(String::as_str).collect();
        names.sort_unstable();
        names
    }

    pub fn is_empty(&self) -> bool {
        self.sockets.is_empty()
    }

    pub fn take(&mut self, name: &str) -> Option<StdListener> {
        self.sockets.remove(name)
    }

    pub fn check_against(&self, binds: &Binds) -> Result<(), String> {
        let expected = [(ACCOUNT_SOCKET, Some(binds.account)), (FEED_SOCKET, binds.feed), (EDGE_SOCKET, binds.edge)];
        for (name, bind) in expected {
            let Some(listener) = self.sockets.get(name) else { continue };
            let actual = listener.local_addr().map_err(|error| format!("인계 소켓 {name}의 주소를 읽지 못했다: {error}"))?;
            match bind {
                None => return Err(format!("인계 소켓 {name}이 왔지만 그 모듈이 꺼져 있다")),
                Some(bind) if !same_address(actual, bind) => return Err(format!("인계 소켓 {name}은 {actual}인데 설정은 {bind}다")),
                Some(_) => {}
            }
        }
        Ok(())
    }
}

fn same_address(actual: SocketAddr, configured: SocketAddr) -> bool {
    actual.port() == configured.port() && (actual.ip() == configured.ip() || (configured.ip().is_unspecified() && actual.ip().is_unspecified()))
}

pub fn into_tokio(listener: StdListener) -> Result<TcpListener, String> {
    listener.set_nonblocking(true).map_err(|error| format!("인계 소켓을 비동기로 바꾸지 못했다: {error}"))?;
    TcpListener::from_std(listener).map_err(|error| format!("인계 소켓을 런타임에 올리지 못했다: {error}"))
}

pub async fn acquire(inherited: &mut Inherited, name: &str, bind: SocketAddr) -> Result<TcpListener, String> {
    match inherited.take(name) {
        Some(listener) => into_tokio(listener),
        None => TcpListener::bind(bind).await.map_err(|error| format!("{bind}에 묶지 못했다: {error}")),
    }
}
