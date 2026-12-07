use std::io::Write;
use std::num::NonZeroUsize;
use std::sync::{Arc, Mutex};

use contract::device::DeviceKeyFingerprint;
use contract::ingest::HubId;
use contract::ticket::{AccountId, Audience, TicketClaims, TicketId, TicketSigner};
use feed_hub::{ConnectionLimits, HubConfig, Now, router, spawn_hub};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

const NOW: i64 = 1_800_000_000;

struct Fixed;

impl Now for Fixed {
    fn unix_secs(&self) -> i64 {
        NOW
    }
}

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn ticket_for(signer: &TicketSigner, account: AccountId) -> String {
    let claims = TicketClaims::new(Audience::Rt, None, account, DeviceKeyFingerprint::from_bytes([2; 32]), TicketId::from_bytes([3; 16]), NOW).unwrap();
    signer.sign(&claims)
}

async fn connect_status(base: &str, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    let request = format!("{base}/v1/feed?ticket={ticket}").into_client_request().unwrap();
    match tokio_tungstenite::connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
        Err(error) => panic!("{error}"),
    }
}

#[tokio::test]
async fn global_cap_rejection_logs_counts_without_ticket_secrets() {
    let captured = Captured::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt().with_max_level(tracing::Level::WARN).with_ansi(false).with_writer(move || writer.clone()).finish();
    tracing::subscriber::set_global_default(subscriber).unwrap();

    let signer = TicketSigner::from_seed(&[5; 32]).unwrap();
    let (_ingest, ingest_rx) = mpsc::channel(16);
    let (demand_tx, _demand_rx) = mpsc::channel(16);
    let (hub, _task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    let limits = ConnectionLimits { max_connections: NonZeroUsize::new(1).unwrap(), max_connections_per_account: NonZeroUsize::new(5).unwrap() };
    let app = router(hub, signer.public_key(), Fixed, limits);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let first = connect_status(&base, &ticket_for(&signer, AccountId::from_bytes([1; 16]))).await.unwrap();
    let ticket_b = ticket_for(&signer, AccountId::from_bytes([2; 16]));
    let ticket_c = ticket_for(&signer, AccountId::from_bytes([3; 16]));

    assert_eq!(connect_status(&base, &ticket_b).await.err(), Some(503));
    assert_eq!(connect_status(&base, &ticket_c).await.err(), Some(503));

    let logs = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("전체 동시 접속 상한에 닿아 연결을 거절했다"), "{logs}");
    assert!(logs.contains("active=1") && logs.contains("max_connections=1"), "{logs}");
    assert!(logs.contains("rejected=1") && logs.contains("rejected=2"), "{logs}");
    assert!(!logs.contains(&ticket_b) && !logs.contains(&ticket_c), "{logs}");
    drop(first);
}
