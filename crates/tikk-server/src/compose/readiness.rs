use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const RETRY: Duration = Duration::from_millis(100);
const ANSWER_WITHIN: Duration = Duration::from_secs(1);

fn loopback(bind: SocketAddr) -> SocketAddr {
    if bind.ip().is_unspecified() { SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), bind.port()) } else { bind }
}

async fn answers_http(address: SocketAddr) -> bool {
    let attempt = async {
        let mut stream = TcpStream::connect(address).await.ok()?;
        stream.write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").await.ok()?;
        let mut head = [0u8; 8];
        stream.read_exact(&mut head).await.ok()?;
        Some(head.starts_with(b"HTTP/1."))
    };
    tokio::time::timeout(ANSWER_WITHIN, attempt).await.ok().flatten().unwrap_or(false)
}

pub async fn wait_until_answering(name: &str, bind: SocketAddr, timeout: Duration) -> Result<(), String> {
    let address = loopback(bind);
    let polling = async {
        while !answers_http(address).await {
            tokio::time::sleep(RETRY).await;
        }
    };
    tokio::time::timeout(timeout, polling).await.map_err(|_| format!("{name}({address})가 {}초 안에 HTTP 응답을 주지 않았다", timeout.as_secs()))
}
