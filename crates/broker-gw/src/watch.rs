use std::sync::Arc;
use std::time::Duration;

use contract::Broker;
use contract::gateway::{AccountUpdate, BrokerAccountRef, BrokerSessionState, GatewayEvent, OrderNo};
use contract::secret::SecretText;
use futures_util::future::BoxFuture;
use futures_util::{SinkExt, StreamExt};
use server::config::Secret;
use server::kiwoom::error::Category;
use server::kiwoom::wire::{AccountKind, RealItem, WsControl, WsFrame, account_reg_message, login_message, parse_ws_frame};
use tokio::sync::broadcast;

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
    fn connect(&self) -> BoxFuture<'static, Option<Box<dyn AccountLink>>>;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct NoAccountSocket;

impl AccountSocket for NoAccountSocket {
    fn connect(&self) -> BoxFuture<'static, Option<Box<dyn AccountLink>>> {
        Box::pin(async { None })
    }
}

#[derive(Debug, Clone)]
pub struct KiwoomAccountSocket {
    pub url: String,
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

impl KiwoomAccountSocket {
    pub fn live() -> KiwoomAccountSocket {
        KiwoomAccountSocket { url: server::config::KIWOOM_WS_URL.to_owned() }
    }
}

impl AccountSocket for KiwoomAccountSocket {
    fn connect(&self) -> BoxFuture<'static, Option<Box<dyn AccountLink>>> {
        let url = self.url.clone();
        Box::pin(async move {
            let (stream, _) = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(url.as_str())).await.ok()?.ok()?;
            Some(Box::new(TungsteniteLink(stream)) as Box<dyn AccountLink>)
        })
    }
}

pub struct WatchTask(tokio::task::JoinHandle<()>);

impl WatchTask {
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

fn same_account(text: &str, target: &BrokerAccountRef) -> bool {
    text.trim().replace('-', "") == target.broker_account.as_str().replace('-', "")
}

fn update_of(event: &server::kiwoom::wire::AccountEvent) -> AccountUpdate {
    match event.kind {
        AccountKind::Balance => AccountUpdate::BalanceChanged,
        AccountKind::OrderFill => {
            let fill = event.fill.as_ref();
            AccountUpdate::OrderChanged { order_no: fill.and_then(|fill| fill.order_no.as_deref()).and_then(|text| OrderNo::parse(text).ok()), filled_quantity: fill.and_then(|fill| fill.quantity) }
        }
    }
}

enum Ended {
    Lost,
    Blocked,
}

async fn acked(link: &mut dyn AccountLink, control: WsControl) -> Result<(), Ended> {
    let wait = async {
        loop {
            let text = link.recv().await.ok_or(Ended::Lost)?;
            match parse_ws_frame(&text) {
                Ok(WsFrame::Ack { control: got, result }) if got == control => {
                    return match result {
                        Ok(()) => Ok(()),
                        Err(rejection) if matches!(rejection.category, Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate) => Err(Ended::Blocked),
                        Err(_) => Err(Ended::Lost),
                    };
                }
                Ok(WsFrame::Ping) if !link.send(text).await => return Err(Ended::Lost),
                _ => {}
            }
        }
    };
    tokio::time::timeout(ACK_TIMEOUT, wait).await.unwrap_or(Err(Ended::Lost))
}

async fn session(link: &mut dyn AccountLink, token: &SecretText, target: &BrokerAccountRef, events: &broadcast::Sender<GatewayEvent>, connected: &mut bool) -> Ended {
    if !link.send(login_message(&Secret::new(token.expose().to_owned())).expose().clone()).await {
        return Ended::Lost;
    }
    if let Err(ended) = acked(link, WsControl::Login).await {
        return ended;
    }
    if !link.send(account_reg_message()).await {
        return Ended::Lost;
    }
    if let Err(ended) = acked(link, WsControl::Reg).await {
        return ended;
    }
    *connected = true;
    let _ = events.send(GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Connected });
    while let Ok(Some(text)) = tokio::time::timeout(IDLE_TIMEOUT, link.recv()).await {
        match parse_ws_frame(&text) {
            Ok(WsFrame::Ping) => {
                if !link.send(text).await {
                    return Ended::Lost;
                }
            }
            Ok(WsFrame::Real(items)) => {
                for item in items {
                    if let Ok(RealItem::Account(event)) = item
                        && same_account(event.account.expose(), target)
                    {
                        let _ = events.send(GatewayEvent::Account { target: target.clone(), update: update_of(&event) });
                    }
                }
            }
            Ok(_) => {}
            Err(_) => tracing::warn!("키움 계좌 실시간 메시지를 읽지 못했다"),
        }
    }
    Ended::Lost
}

pub fn spawn_kiwoom_watch(socket: Arc<dyn AccountSocket>, token: SecretText, target: BrokerAccountRef, events: broadcast::Sender<GatewayEvent>) -> WatchTask {
    WatchTask(tokio::spawn(async move {
        let mut attempt = 0usize;
        loop {
            let ended = match socket.connect().await {
                Some(mut link) => {
                    let mut connected = false;
                    let ended = session(link.as_mut(), &token, &target, &events, &mut connected).await;
                    if connected {
                        attempt = 0;
                    }
                    ended
                }
                None => Ended::Lost,
            };
            if let Ended::Blocked = ended {
                tracing::warn!("키움 계좌 실시간 로그인이 막혔다");
                let _ = events.send(GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::AuthBlocked });
                return;
            }
            let _ = events.send(GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Reconnecting });
            tokio::time::sleep(RECONNECT_DELAYS[attempt.min(RECONNECT_DELAYS.len() - 1)]).await;
            attempt += 1;
        }
    }))
}
