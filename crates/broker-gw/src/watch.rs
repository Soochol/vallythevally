use std::time::Duration;

use contract::Broker;
use futures_util::future::BoxFuture;
use futures_util::{SinkExt, StreamExt};

pub const RECONNECT_DELAYS: [Duration; 4] = [Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(5), Duration::from_secs(10)];
pub const ACK_TIMEOUT: Duration = Duration::from_secs(10);
pub const EVENT_BUFFER: usize = 256;
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(90);

pub trait AccountLink: Send {
    fn send(&mut self, text: String) -> BoxFuture<'_, bool>;
    fn recv(&mut self) -> BoxFuture<'_, Option<String>>;
}

pub trait AccountSocket: Send + Sync + 'static {
    fn connect(&self, broker: Broker) -> BoxFuture<'static, Option<Box<dyn AccountLink>>>;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct NoAccountSocket;

impl AccountSocket for NoAccountSocket {
    fn connect(&self, _broker: Broker) -> BoxFuture<'static, Option<Box<dyn AccountLink>>> {
        Box::pin(async { None })
    }
}

#[derive(Debug, Clone)]
pub struct LiveAccountSockets {
    pub kiwoom_url: String,
    pub kis_url: String,
}

struct TungsteniteLink(tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>);

impl AccountLink for TungsteniteLink {
    fn send(&mut self, text: String) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.0.send(tokio_tungstenite::tungstenite::Message::Text(text.into())).await.is_ok() })
    }

    fn recv(&mut self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            loop {
                match self.0.next().await? {
                    Ok(tokio_tungstenite::tungstenite::Message::Text(text)) => return Some(text.to_string()),
                    Ok(tokio_tungstenite::tungstenite::Message::Close(_)) | Err(_) => return None,
                    Ok(_) => continue,
                }
            }
        })
    }
}

impl LiveAccountSockets {
    pub fn live() -> LiveAccountSockets {
        LiveAccountSockets { kiwoom_url: server::config::KIWOOM_WS_URL.to_owned(), kis_url: server::config::KIS_WS_URL.to_owned() }
    }
}

impl AccountSocket for LiveAccountSockets {
    fn connect(&self, broker: Broker) -> BoxFuture<'static, Option<Box<dyn AccountLink>>> {
        let url = match broker {
            Broker::Kiwoom => self.kiwoom_url.clone(),
            Broker::Kis => self.kis_url.clone(),
        };
        Box::pin(async move {
            let (stream, _) = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(url.as_str())).await.ok()?.ok()?;
            Some(Box::new(TungsteniteLink(stream)) as Box<dyn AccountLink>)
        })
    }
}

pub struct WatchTask(tokio::task::JoinHandle<()>);

impl WatchTask {
    pub(crate) fn spawn(task: impl std::future::Future<Output = ()> + Send + 'static) -> WatchTask {
        WatchTask(tokio::spawn(task))
    }

    pub fn finished(&self) -> bool {
        self.0.is_finished()
    }
}

impl Drop for WatchTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl std::fmt::Debug for WatchTask {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WatchTask")
    }
}

pub(crate) enum Ended {
    Lost,
    Blocked,
}
