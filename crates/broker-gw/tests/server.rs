mod common;

use std::net::IpAddr;
use std::sync::Arc;

use broker_gw::*;
use common::sealing::*;
use common::*;
use contract::Broker;
use contract::envelope::{GatewayKeyCertificate, KeyBundle, RecipientKeyId, RootSignature, SealedEnvelope};
use contract::gateway::{BrokerRefusal, ConnectRejected, ConnectReply, EgressAssignment, GatewayCall, GatewayEgress, GatewayErrorCode, GatewayOutcome, GatewayReply, GatewayRequest, GatewayServerMessage, KeysAccepted, LeaseUntil, RequestId};
use contract::ticket::{Audience, CellId};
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
    start_with(Arc::new(NoAccountSocket)).await
}

async fn start_with(socket: Arc<dyn AccountSocket>) -> Running {
    start_full(socket, SyntheticBroker::default()).await
}

async fn start_full(socket: Arc<dyn AccountSocket>, broker: SyntheticBroker) -> Running {
    start_with_egress(socket, broker, Vec::new()).await
}

async fn start_with_egress(socket: Arc<dyn AccountSocket>, broker: SyntheticBroker, egress_ips: Vec<IpAddr>) -> Running {
    let key = GatewayKey::derive(RecipientKeyId(9), &[30; 32]);
    let config = GatewayConfig { app_origin: APP.to_owned(), vault_origin: VAULT.to_owned(), ticket_key: signer().public_key(), certificate: certificate(&key), egress_ips };
    let cell = Cell::new(CellConfig::new(CELL), MemoryLeases::default(), gateway_secret());
    let gateway = Arc::new(Gateway::new(cell, broker, GatewayKey::derive(RecipientKeyId(9), &[30; 32]), config, Fixed).with_account_socket(socket));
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
async fn the_gateway_key_certificate_is_served_to_the_vault_origin() {
    let running = start().await;
    let response = running.http.get(format!("http://{}/v1/gateway-key", running.base)).send().await.unwrap();
    assert_eq!(response.headers()["access-control-allow-origin"], VAULT);
    let served: GatewayKeyCertificate = response.json().await.unwrap();
    assert_eq!((served.recipient, served.public_key), (running.key.recipient(), running.key.public_key()));
}

#[tokio::test]
async fn the_gateway_egress_route_serves_configured_ips_to_the_app_origin() {
    let unconfigured = start().await;
    let missing = unconfigured.http.get(format!("http://{}/v1/gateway-egress", unconfigured.base)).send().await.unwrap();
    assert_eq!(missing.status(), 404);
    assert_eq!(missing.headers()["access-control-allow-origin"], APP);
    assert_eq!(missing.headers()["vary"], "Origin");

    let ips = vec!["203.0.113.10".parse().unwrap(), "198.51.100.7".parse().unwrap()];
    let configured = start_with_egress(Arc::new(NoAccountSocket), SyntheticBroker::default(), ips).await;
    let response = configured.http.get(format!("http://{}/v1/gateway-egress", configured.base)).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["access-control-allow-origin"], APP);
    assert_eq!(response.headers()["vary"], "Origin");
    let raw: serde_json::Value = response.json().await.unwrap();
    assert_eq!(raw, serde_json::json!({ "ips": ["203.0.113.10", "198.51.100.7"], "assignment": "register_all" }));
    let decoded: GatewayEgress = serde_json::from_value(raw).unwrap();
    assert_eq!(decoded, GatewayEgress { ips: vec!["203.0.113.10".to_owned(), "198.51.100.7".to_owned()], assignment: EgressAssignment::RegisterAll });
}

#[tokio::test]
async fn the_brokers_route_lists_the_enabled_brokers_without_secrets_to_the_vault_and_app_origins() {
    let running = start().await;
    let url = format!("http://{}/v1/brokers", running.base);
    let to_vault = running.http.get(&url).header("origin", VAULT).send().await.unwrap();
    assert_eq!(to_vault.status(), 200);
    assert_eq!(to_vault.headers()["access-control-allow-origin"], VAULT);
    assert_eq!(to_vault.headers()["vary"], "Origin");
    let raw: serde_json::Value = to_vault.json().await.unwrap();
    assert_eq!(raw, serde_json::json!({ "brokers": ["kiwoom", "kis"] }));
    let to_app = running.http.get(&url).header("origin", APP).send().await.unwrap();
    assert_eq!(to_app.headers()["access-control-allow-origin"], APP);
    let decoded: contract::gateway::GatewayBrokers = serde_json::from_value(raw).unwrap();
    assert_eq!(decoded.brokers, vec![Broker::Kiwoom, Broker::Kis]);
}

#[tokio::test]
async fn the_health_route_reports_counts_only() {
    let running = start().await;
    let health: serde_json::Value = running.http.get(format!("http://{}/internal/v1/health", running.base)).send().await.unwrap().json().await.unwrap();
    assert_eq!(health, serde_json::json!({ "cell": CELL.0, "actors": 0, "capacity": broker_gw::DEFAULT_CAPACITY, "lease": false }));
}

#[tokio::test]
async fn keys_from_the_vault_create_an_actor_and_new_tokens_come_back_sealed() {
    let running = start().await;
    let a = tenant(1, CELL);
    let body = sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 1);
    assert!(!String::from_utf8_lossy(&body).contains("SYNTH-"));
    let response = post_keys(&running, VAULT, &gw_ticket(1), body).await;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["access-control-allow-origin"], VAULT);
    let accepted: KeysAccepted = response.json().await.unwrap();
    assert_eq!(accepted.reply, ConnectReply { brokers: vec![Broker::Kiwoom], order_switch: false, lease: LeaseUntil::GracePeriod });
    let sealed_tokens = SealedEnvelope::from_base64url(&accepted.sealed_tokens.unwrap()).unwrap();
    let tokens = open_tokens(&VAULT_SEED, &sealed_tokens, &a).unwrap().tokens;
    assert_eq!(tokens.len(), 1);
    assert_eq!(tokens[0].access_token.expose(), "SYNTH-TOKEN-0-kw");
    assert!(gateway_secret().verify(a.account(), &tokens[0]));
    assert!(running.gateway.cell.lock().unwrap().actor(&a).is_some());
}

#[tokio::test]
async fn a_replayed_expired_or_foreign_envelope_is_refused() {
    let running = start().await;
    let a = tenant(1, CELL);
    let body = sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 2);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), body.clone()).await.status(), 200);
    let replay = post_keys(&running, VAULT, &gw_ticket(1), body).await;
    assert_eq!(replay.status(), 400);
    assert_eq!(replay.json::<ConnectRejected>().await.unwrap().code, GatewayErrorCode::EnvelopeRejected);

    let foreign = post_keys(&running, VAULT, &gw_ticket(2), sealed(&running, &a, vec![key(Broker::Kiwoom, "other")], 3)).await;
    assert_eq!(foreign.json::<ConnectRejected>().await.unwrap().code, GatewayErrorCode::EnvelopeRejected);
    let late = seal_keys(&KeyBundle { token_return_key: vault_return_key(&VAULT_SEED), ..bundle(vec![key(Broker::Kiwoom, "late")]) }, &running.key.public_key(), running.key.recipient(), &a, NOW_SECS, [4; 16]);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), late.to_bytes().unwrap()).await.status(), 400);
    assert_eq!(running.gateway.cell.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn the_key_route_needs_the_vault_origin_a_gw_ticket_and_octets() {
    let running = start().await;
    let a = tenant(1, CELL);
    assert_eq!(post_keys(&running, APP, &gw_ticket(1), sealed(&running, &a, vec![key(Broker::Kiwoom, "k")], 5)).await.status(), 403);
    assert_eq!(post_keys(&running, VAULT, &ticket(Audience::Rt, None, 1, NOW_SECS), sealed(&running, &a, vec![key(Broker::Kiwoom, "k")], 6)).await.status(), 401);
    assert_eq!(post_keys(&running, VAULT, &ticket(Audience::Gw, Some(CellId(4)), 1, NOW_SECS), sealed(&running, &a, vec![key(Broker::Kiwoom, "k")], 7)).await.status(), 401);
    let json = running.http.post(format!("http://{}/v1/keys", running.base)).header("Origin", VAULT).header("Authorization", format!("Bearer {}", gw_ticket(1))).header("Content-Type", "application/json").body("{}").send().await.unwrap();
    assert_eq!(json.status(), 415);
    let huge = post_keys(&running, VAULT, &gw_ticket(1), vec![0; MAX_ENVELOPE_BODY_BYTES + 1]).await;
    assert_eq!(huge.status(), 413);
    let preflight = running.http.request(reqwest::Method::OPTIONS, format!("http://{}/v1/keys", running.base)).header("Origin", VAULT).send().await.unwrap();
    assert_eq!(preflight.status(), 204);
    assert_eq!(preflight.headers()["access-control-allow-headers"], "authorization, content-type");
    let other = running.http.request(reqwest::Method::OPTIONS, format!("http://{}/v1/keys", running.base)).header("Origin", APP).send().await.unwrap();
    assert_eq!(other.status(), 403);
    assert!(running.gateway.cell.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_second_account_on_the_same_key_gets_409_key_in_use() {
    let running = start().await;
    let shared = key(Broker::Kiwoom, "shared");
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &tenant(1, CELL), vec![shared.clone()], 8)).await.status(), 200);
    let second = post_keys(&running, VAULT, &gw_ticket(2), sealed(&running, &tenant(2, CELL), vec![shared], 9)).await;
    assert_eq!(second.status(), 409);
    let body: serde_json::Value = second.json().await.unwrap();
    assert_eq!(body, serde_json::json!({ "code": "key_in_use" }));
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

#[tokio::test]
async fn the_account_socket_attaches_to_the_actor_and_detaches_on_close() {
    let running = start().await;
    let a = tenant(1, CELL);
    assert_eq!(account_socket(&running, VAULT, &gw_ticket(1)).await.err(), Some(403));
    assert_eq!(account_socket(&running, APP, &ticket(Audience::Rt, None, 1, NOW_SECS)).await.err(), Some(401));

    let mut early = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    assert_eq!(serde_json::from_str::<ConnectRejected>(&next_text(&mut early).await).unwrap().code, GatewayErrorCode::NotConnected);

    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 10)).await.status(), 200);
    let mut socket = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    let reply: ConnectReply = serde_json::from_str(&next_text(&mut socket).await).unwrap();
    assert_eq!(reply.brokers, vec![Broker::Kiwoom]);
    assert_eq!(running.gateway.cell.lock().unwrap().actor(&a).unwrap().presence(), Presence::Attached { connections: 1 });

    let lease = GatewayRequest { id: RequestId(4), call: GatewayCall::Lease { until: LeaseUntil::MarketClose } };
    socket.send(Message::Text(serde_json::to_string(&lease).unwrap().into())).await.unwrap();
    let GatewayServerMessage::Response(response) = serde_json::from_str(&next_text(&mut socket).await).unwrap() else { panic!() };
    assert_eq!(response.id, RequestId(4));
    assert!(matches!(response.outcome, GatewayOutcome::Ok { reply: GatewayReply::Lease { until: LeaseUntil::MarketClose } }));

    socket.close(None).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while running.gateway.cell.lock().unwrap().actor(&a).unwrap().presence() != (Presence::Detached { since_ms: NOW_MS }) {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_malformed_request_or_a_smuggled_account_field_ends_the_socket() {
    let running = start().await;
    let a = tenant(1, CELL);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 11)).await.status(), 200);
    let mut socket = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    next_text(&mut socket).await;
    socket.send(Message::Text(r#"{"id":1,"call":{"type":"detach"},"accountId":"AQEBAQEBAQEBAQEBAQEBAQ"}"#.into())).await.unwrap();
    let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while let Some(message) = socket.next().await {
            if matches!(message, Ok(Message::Close(_)) | Err(_)) {
                return;
            }
        }
    })
    .await;
    assert!(ended.is_ok());
    assert!(running.gateway.cell.lock().unwrap().actor(&a).is_some());
}

#[tokio::test]
async fn a_gw_ticket_works_once() {
    let running = start().await;
    let a = tenant(1, CELL);
    let once = gw_ticket(1);
    assert_eq!(post_keys(&running, VAULT, &once, sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 12)).await.status(), 200);
    assert_eq!(post_keys(&running, VAULT, &once, sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 13)).await.status(), 401);
    assert_eq!(account_socket(&running, APP, &once).await.err(), Some(401));
    let socket_ticket = gw_ticket(1);
    assert!(account_socket(&running, APP, &socket_ticket).await.is_ok());
    assert_eq!(account_socket(&running, APP, &socket_ticket).await.err(), Some(401));
}

#[tokio::test]
async fn account_events_reach_the_account_socket() {
    let scripted = Arc::new(common::scripted::ScriptedSocket::default());
    let running = start_with(Arc::new(common::scripted::SharedSocket(scripted.clone()))).await;
    let a = tenant(1, CELL);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 20)).await.status(), 200);
    let mut socket = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    next_text(&mut socket).await;
    let mut peer = scripted.prepare();
    let target = contract::gateway::BrokerAccountRef { broker: Broker::Kiwoom, broker_account: contract::gateway::BrokerAccountNo::parse("1234567890").unwrap() };
    let watch = GatewayRequest { id: RequestId(7), call: GatewayCall::WatchAccount { target: target.clone() } };
    socket.send(Message::Text(serde_json::to_string(&watch).unwrap().into())).await.unwrap();
    let GatewayServerMessage::Response(response) = serde_json::from_str(&next_text(&mut socket).await).unwrap() else { panic!() };
    assert!(matches!(response.outcome, GatewayOutcome::Ok { reply: GatewayReply::Done }));

    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"REG","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    peer.push.send(serde_json::json!({ "trnm": "REAL", "data": [{ "type": "04", "name": "잔고", "item": "", "values": { "9201": "1234567890" } }] }).to_string()).unwrap();
    let first: GatewayServerMessage = serde_json::from_str(&next_text(&mut socket).await).unwrap();
    assert_eq!(first, GatewayServerMessage::Event(contract::gateway::GatewayEvent::Session { broker: Broker::Kiwoom, state: contract::gateway::BrokerSessionState::Connected }));
    let second: GatewayServerMessage = serde_json::from_str(&next_text(&mut socket).await).unwrap();
    assert_eq!(second, GatewayServerMessage::Event(contract::gateway::GatewayEvent::Account { target, update: contract::gateway::AccountUpdate::BalanceChanged }));
}

#[tokio::test]
async fn a_detach_on_one_socket_closes_the_other_sockets_of_the_account() {
    let running = start().await;
    let a = tenant(1, CELL);
    assert_eq!(post_keys(&running, VAULT, &gw_ticket(1), sealed(&running, &a, vec![key(Broker::Kiwoom, "kw")], 30)).await.status(), 200);
    let mut first = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    next_text(&mut first).await;
    let mut second = account_socket(&running, APP, &gw_ticket(1)).await.unwrap();
    next_text(&mut second).await;
    let detach = GatewayRequest { id: RequestId(3), call: GatewayCall::Detach };
    first.send(Message::Text(serde_json::to_string(&detach).unwrap().into())).await.unwrap();
    let rejected: ConnectRejected = serde_json::from_str(&next_text(&mut second).await).unwrap();
    assert_eq!(rejected.code, GatewayErrorCode::NotConnected);
}

#[tokio::test]
async fn events_keep_flowing_while_a_slow_query_is_pending() {
    let scripted = Arc::new(common::scripted::ScriptedSocket::default());
    let running_slow = start_full(Arc::new(common::scripted::SharedSocket(scripted.clone())), SyntheticBroker::default()).await;
    let a = tenant(1, CELL);
    assert_eq!(post_keys(&running_slow, VAULT, &gw_ticket(1), sealed(&running_slow, &a, vec![key(Broker::Kiwoom, "kw")], 31)).await.status(), 200);
    let mut socket = account_socket(&running_slow, APP, &gw_ticket(1)).await.unwrap();
    next_text(&mut socket).await;
    let mut peer = scripted.prepare();
    let target = contract::gateway::BrokerAccountRef { broker: Broker::Kiwoom, broker_account: contract::gateway::BrokerAccountNo::parse("1234567890").unwrap() };
    socket.send(Message::Text(serde_json::to_string(&GatewayRequest { id: RequestId(1), call: GatewayCall::WatchAccount { target: target.clone() } }).unwrap().into())).await.unwrap();
    next_text(&mut socket).await;
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    peer.sent.recv().await.unwrap();
    peer.push.send(r#"{"trnm":"REG","return_code":0,"return_msg":""}"#.to_owned()).unwrap();
    next_text(&mut socket).await;
    let slow = GatewayRequest { id: RequestId(2), call: GatewayCall::Balance { target: target.clone() } };
    {
        let mut cell = running_slow.gateway.cell.lock().unwrap();
        let limits = cell.actor_mut(&a).unwrap().limits_mut(&key(Broker::Kiwoom, "kw").fingerprint()).unwrap();
        for _ in 0..5 {
            limits.try_send("kt00018", Priority::Screen, NOW_MS).unwrap();
        }
    }
    socket.send(Message::Text(serde_json::to_string(&slow).unwrap().into())).await.unwrap();
    peer.push.send(serde_json::json!({ "trnm": "REAL", "data": [{ "type": "04", "name": "잔고", "item": "", "values": { "9201": "1234567890" } }] }).to_string()).unwrap();
    let event: GatewayServerMessage = serde_json::from_str(&next_text(&mut socket).await).unwrap();
    assert_eq!(event, GatewayServerMessage::Event(contract::gateway::GatewayEvent::Account { target, update: contract::gateway::AccountUpdate::BalanceChanged }));
}

#[tokio::test]
async fn broker_token_refusals_map_to_categories_without_exposing_raw_codes() {
    let kiwoom = Arc::new(common::synthetic::SyntheticKiwoom::default());
    let kis = Arc::new(common::synthetic::SyntheticKis::default());
    let transports = Transports { kiwoom: kiwoom.clone(), kis: kis.clone() };
    let key = GatewayKey::derive(RecipientKeyId(9), &[30; 32]);
    let config = GatewayConfig { app_origin: APP.to_owned(), vault_origin: VAULT.to_owned(), ticket_key: signer().public_key(), certificate: certificate(&key), egress_ips: Vec::new() };
    let cell = Cell::new(CellConfig::new(CELL), MemoryLeases::default(), gateway_secret());
    let gateway = Arc::new(Gateway::new(cell, transports, GatewayKey::derive(RecipientKeyId(9), &[30; 32]), config, Fixed));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
    let app = router(gateway.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let http = reqwest::Client::new();
    let a = tenant(1, CELL);
    let send = |broker: Broker, nonce: u8| {
        let bundle = KeyBundle { token_return_key: vault_return_key(&VAULT_SEED), ..bundle(vec![common::key(broker, &format!("k{nonce}"))]) };
        let body = seal_keys(&bundle, &key.public_key(), key.recipient(), &a, NOW_SECS + 60, [nonce; 16]).to_bytes().unwrap();
        http.post(format!("http://{base}/v1/keys")).header("Origin", VAULT).header("Authorization", format!("Bearer {}", gw_ticket(1))).header("Content-Type", "application/octet-stream").body(body).send()
    };

    let kiwoom_cases = [
        (200, r#"{"return_code":3,"return_msg":"[8050:지정단말기 인증에 실패했습니다]"}"#, GatewayErrorCode::AuthBlocked, Some(BrokerRefusal::IpNotRegistered), "8050"),
        (200, r#"{"return_code":3,"return_msg":"[8001:App Key와 Secret Key 검증에 실패했습니다]"}"#, GatewayErrorCode::AuthBlocked, Some(BrokerRefusal::KeyRejected), "8001"),
        (200, r#"{"return_code":3,"return_msg":"[8002:App Key 검증 실패]"}"#, GatewayErrorCode::AuthBlocked, Some(BrokerRefusal::KeyRejected), "8002"),
        (200, r#"{"return_code":3,"return_msg":"[8010:인증 차단]"}"#, GatewayErrorCode::AuthBlocked, Some(BrokerRefusal::KeyRejected), "8010"),
        (200, r#"{"return_code":3,"return_msg":"[8030:권한 없음]"}"#, GatewayErrorCode::AuthBlocked, Some(BrokerRefusal::KeyRejected), "8030"),
        (200, r#"{"return_code":3,"return_msg":"[1999:시스템 점검]"}"#, GatewayErrorCode::BrokerUnavailable, Some(BrokerRefusal::BrokerDown), "1999"),
        (503, "<html>503</html>", GatewayErrorCode::BrokerUnavailable, Some(BrokerRefusal::BrokerDown), "503"),
        (502, r#"{"return_code":3,"return_msg":"[8100:알 수 없는 게이트웨이 오류]"}"#, GatewayErrorCode::BrokerUnavailable, Some(BrokerRefusal::BrokerDown), "8100"),
        (200, r#"{"return_code":3,"return_msg":"[8005:Token이 유효하지 않습니다]"}"#, GatewayErrorCode::AuthUncertain, None, "8005"),
    ];
    for (index, (status, body, expected_code, expected_refusal, raw)) in kiwoom_cases.into_iter().enumerate() {
        kiwoom.queue("au10001", (status, None, body.to_owned()));
        let response = send(Broker::Kiwoom, 40 + u8::try_from(index).unwrap()).await.unwrap();
        assert_eq!(response.status(), 502, "{raw}");
        let text = response.text().await.unwrap();
        assert!(!text.contains(raw), "{text}");
        let rejected: ConnectRejected = serde_json::from_str(&text).unwrap();
        assert_eq!((rejected.code, rejected.refusal), (expected_code, expected_refusal), "{raw}");
        assert_eq!(text.contains("refusal"), expected_refusal.is_some(), "{text}");
    }

    kiwoom.lost.lock().unwrap().insert("au10001".to_owned(), 1);
    let lost = send(Broker::Kiwoom, 60).await.unwrap();
    assert_eq!(lost.status(), 502);
    assert_eq!(lost.json::<ConnectRejected>().await.unwrap(), ConnectRejected { code: GatewayErrorCode::BrokerUnavailable, refusal: Some(BrokerRefusal::BrokerDown) });

    kis.queue_token((403, None, r#"{"error_description":"인증 실패","error_code":"EGW00999"}"#.to_owned()));
    let kis_auth = send(Broker::Kis, 61).await.unwrap();
    assert_eq!(kis_auth.status(), 502);
    let kis_auth_text = kis_auth.text().await.unwrap();
    assert!(!kis_auth_text.contains("EGW00999"), "{kis_auth_text}");
    assert_eq!(serde_json::from_str::<ConnectRejected>(&kis_auth_text).unwrap(), ConnectRejected { code: GatewayErrorCode::AuthBlocked, refusal: Some(BrokerRefusal::KeyRejected) });

    kis.queue_token((502, None, String::new()));
    let kis_down = send(Broker::Kis, 62).await.unwrap();
    assert_eq!(kis_down.status(), 502);
    assert_eq!(kis_down.json::<ConnectRejected>().await.unwrap(), ConnectRejected { code: GatewayErrorCode::BrokerUnavailable, refusal: Some(BrokerRefusal::BrokerDown) });
    assert!(gateway.cell.lock().unwrap().is_empty());
}
