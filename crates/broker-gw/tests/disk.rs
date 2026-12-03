mod common;

use std::path::PathBuf;

use std::sync::Arc;

use broker_gw::*;
use common::sealing::*;
use common::*;
use contract::Broker;
use contract::envelope::{GatewayKeyCertificate, KeyBundle, RecipientKeyId, RootSignature};
use contract::gateway::{GatewayCall, GatewayRequest, LeaseUntil, RequestId};
use contract::ticket::Audience;
use futures_util::{SinkExt, StreamExt};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

const APP: &str = "https://tikk.example";
const VAULT: &str = "https://vault.tikk.example";
const VAULT_SEED: [u8; 32] = [31; 32];

struct Fixed;

impl Now for Fixed {
    fn now_ms(&self) -> i64 {
        NOW_MS
    }
}

struct Running {
    base: String,
    gateway: Arc<Gateway<MemoryLeases, SyntheticBroker, Fixed>>,
    key: GatewayKey,
    http: reqwest::Client,
}

fn certificate(key: &GatewayKey) -> GatewayKeyCertificate {
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
    let root = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
    let not_after = NOW_SECS + 86_400;
    let signature = root.sign(&rng, &GatewayKeyCertificate::signing_input(key.recipient(), &key.public_key(), not_after)).unwrap();
    GatewayKeyCertificate { recipient: key.recipient(), public_key: key.public_key(), not_after, signature: RootSignature::from_bytes(signature.as_ref().try_into().unwrap()) }
}

async fn start() -> Running {
    let key = GatewayKey::derive(RecipientKeyId(9), &[30; 32]);
    let config = GatewayConfig { app_origin: APP.to_owned(), vault_origin: VAULT.to_owned(), ticket_key: signer().public_key(), certificate: certificate(&key), egress_ips: Vec::new() };
    let cell = Cell::new(CellConfig::new(CELL), MemoryLeases::default(), gateway_secret());
    let gateway = Arc::new(Gateway::new(cell, SyntheticBroker::default(), GatewayKey::derive(RecipientKeyId(9), &[30; 32]), config, Fixed));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
    let app = router(gateway.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Running { base, gateway, key, http: reqwest::Client::new() }
}

fn sealed(running: &Running, ctx: &TenantCtx, keys: Vec<contract::envelope::BrokerKey>, nonce: u8) -> Vec<u8> {
    let bundle = KeyBundle { token_return_key: vault_return_key(&VAULT_SEED), ..bundle(keys) };
    seal_keys(&bundle, &running.key.public_key(), running.key.recipient(), ctx, NOW_SECS + 60, [nonce; 16]).to_bytes().unwrap()
}

async fn post_keys(running: &Running, origin: &str, ticket: &str, body: Vec<u8>) -> reqwest::Response {
    running.http.post(format!("http://{}/v1/keys", running.base)).header("Origin", origin).header("Authorization", format!("Bearer {ticket}")).header("Content-Type", "application/octet-stream").body(body).send().await.unwrap()
}

fn gw_ticket(account: u8) -> String {
    ticket(Audience::Gw, Some(CELL), account, NOW_SECS)
}

#[tokio::test]
async fn a_full_connect_query_and_revoke_writes_no_file_in_the_cell_working_folder() {
    let folder = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("broker-gw-disk-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    std::env::set_current_dir(&folder).unwrap();

    let running = start().await;
    let a = tenant(1, CELL);
    let keys = vec![key(Broker::Kiwoom, "kw"), key(Broker::Kis, "ks")];
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &a, keys.clone(), 1)).await.status(), 200);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &a, keys, 2)).await.status(), 200);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(2), sealed(&running, &tenant(2, CELL), vec![key(Broker::Kiwoom, "kw")], 3)).await.status(), 409);
    let mut socket = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    next_text(&mut socket).await;
    let lease = GatewayRequest { id: RequestId(1), call: GatewayCall::Lease { until: LeaseUntil::MarketClose } };
    socket.send(Message::Text(serde_json::to_string(&lease).unwrap().into())).await.unwrap();
    next_text(&mut socket).await;
    let detach = GatewayRequest { id: RequestId(2), call: GatewayCall::Detach };
    socket.send(Message::Text(serde_json::to_string(&detach).unwrap().into())).await.unwrap();
    next_text(&mut socket).await;
    running.gateway.cell.lock().unwrap().revoke(a.account());
    running.gateway.tick();

    let written: Vec<_> = std::fs::read_dir(&folder).unwrap().map(|entry| entry.unwrap().path()).collect();
    assert!(written.is_empty(), "{written:?}");
    std::fs::remove_dir(&folder).unwrap();
}

async fn account_socket(running: &Running, origin: &str, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    let mut request = format!("ws://{}/v1/gateway?ticket={ticket}", running.base).into_client_request().unwrap();
    request.headers_mut().insert("Origin", origin.parse().unwrap());
    match tokio_tungstenite::connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
        Err(error) => panic!("{error}"),
    }
}

async fn next_text(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> String {
    loop {
        match socket.next().await.unwrap().unwrap() {
            Message::Text(text) => return text.to_string(),
            Message::Ping(_) | Message::Pong(_) => continue,
            other => panic!("{other:?}"),
        }
    }
}
