mod common;

use std::sync::{Arc, Mutex};

use broker_gw::*;
use common::*;
use contract::Broker;
use contract::device::DeviceKeyFingerprint;
use contract::envelope::{BrokerKey, BrokerToken, KeyBundle, TokenProof};
use contract::gateway::{GatewayCall, GatewayErrorCode, GatewayOutcome, GatewayReply, GatewayRequest, LeaseUntil};
use contract::secret::SecretText;
use contract::ticket::{AccountId, Audience, CellId, TicketClaims, TicketId, TicketSigner};

#[test]
fn tenant_ctx_comes_only_from_a_fresh_gw_ticket_for_this_cell() {
    let public = signer().public_key();
    let ok = TenantCtx::from_ticket(&public, &ticket(Audience::Gw, Some(CELL), 1, NOW_SECS), CELL, NOW_SECS).unwrap();
    assert_eq!((ok.account(), ok.device_key(), ok.cell()), (AccountId::from_bytes([1; 16]), DeviceKeyFingerprint::from_bytes([1; 32]), CELL));
    assert!(TenantCtx::from_ticket(&public, &ticket(Audience::Rt, None, 1, NOW_SECS), CELL, NOW_SECS).is_err());
    assert!(TenantCtx::from_ticket(&public, &ticket(Audience::Gw, Some(CellId(4)), 1, NOW_SECS), CELL, NOW_SECS).is_err());
    assert!(TenantCtx::from_ticket(&public, &ticket(Audience::Gw, Some(CELL), 1, NOW_SECS - 61), CELL, NOW_SECS).is_err());
    let forged = TicketSigner::from_seed(&[8; 32]).unwrap().sign(&TicketClaims::new(Audience::Gw, Some(CELL), AccountId::from_bytes([1; 16]), DeviceKeyFingerprint::from_bytes([1; 32]), TicketId::from_bytes([9; 16]), NOW_SECS).unwrap());
    assert!(TenantCtx::from_ticket(&public, &forged, CELL, NOW_SECS).is_err());
}

#[test]
fn gateway_requests_have_no_account_field() {
    let generated = [
        include_str!("../../../web/src/api/generated/contract/GatewayRequest.ts"),
        include_str!("../../../web/src/api/generated/contract/GatewayCall.ts"),
        include_str!("../../../web/src/api/generated/contract/SignedOrder.ts"),
        include_str!("../../../web/src/api/generated/contract/SignedOrderSwitch.ts"),
        include_str!("../../../web/src/api/generated/contract/OrderCommand.ts"),
        include_str!("../../../web/src/api/generated/contract/BrokerAccountRef.ts"),
    ];
    for text in generated {
        let body = text.lines().filter(|line| line.starts_with("export type")).collect::<String>();
        for banned in ["AccountId", "accountId", "account:", "tenant", "Tenant", "cell"] {
            assert!(!body.contains(banned), "{banned} in {body}");
        }
    }
    for smuggled in [r#"{"id":1,"call":{"type":"detach"},"accountId":"AQEBAQEBAQEBAQEBAQEBAQ"}"#, r#"{"id":1,"call":{"type":"lease","until":"market_close","account":"x"}}"#] {
        assert!(serde_json::from_str::<GatewayRequest>(smuggled).is_err(), "{smuggled}");
    }
}

#[tokio::test]
async fn an_actor_is_reached_only_through_its_own_tenant_ctx() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let (a, b, c) = (tenant(1, CELL), tenant(2, CELL), tenant(3, CELL));
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "a")]), NOW_MS).await.unwrap();
    connect(&cell, &broker, &b, bundle(vec![key(Broker::Kiwoom, "b")]), NOW_MS).await.unwrap();

    let mut guard = cell.lock().unwrap();
    let response = guard.handle(&a, request(GatewayCall::Lease { until: LeaseUntil::MarketClose }));
    assert!(matches!(response.outcome, GatewayOutcome::Ok { reply: GatewayReply::Lease { until: LeaseUntil::MarketClose } }));
    assert_eq!(guard.actor(&a).unwrap().lease(), LeaseUntil::MarketClose);
    assert_eq!(guard.actor(&b).unwrap().lease(), LeaseUntil::GracePeriod);
    assert_eq!(error_code(&guard.handle(&c, request(GatewayCall::Detach))), Some(GatewayErrorCode::NotConnected));
    assert!(guard.actor(&tenant(1, CellId(4))).is_none());

    guard.handle(&a, request(GatewayCall::Detach));
    assert!(guard.actor(&a).is_none());
    assert!(guard.actor(&b).is_some());
    assert_eq!(guard.actor(&b).unwrap().account(), AccountId::from_bytes([2; 16]));
}

#[tokio::test]
async fn a_second_actor_on_the_same_key_gets_key_in_use_in_this_cell_and_in_other_cells() {
    let leases = MemoryLeases::default();
    let here = cell_with(leases.clone(), CELL);
    let there = cell_with(leases.clone(), CellId(4));
    let broker = SyntheticBroker::default();
    connect(&here, &broker, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "shared")]), NOW_MS).await.unwrap();
    assert_eq!(leases.len(), 1);

    let same_cell = connect(&here, &broker, &tenant(2, CELL), bundle(vec![key(Broker::Kis, "own"), key(Broker::Kiwoom, "shared")]), NOW_MS).await;
    assert_eq!(same_cell.unwrap_err(), ConnectError::KeyInUse);
    let other_cell = connect(&there, &broker, &tenant(5, CellId(4)), bundle(vec![key(Broker::Kiwoom, "shared")]), NOW_MS).await;
    assert_eq!(other_cell.unwrap_err(), ConnectError::KeyInUse);
    assert_eq!(leases.len(), 1);
    assert_eq!(broker.issued(), 1);
    assert_eq!(leases.holder(LeaseKey::of(&key(Broker::Kiwoom, "shared").fingerprint())), Some(CELL));
}

#[tokio::test]
async fn the_same_account_reattaches_without_issuing_and_detaches_per_connection() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "a")]), NOW_MS).await.unwrap();
    let again = connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "a")]), NOW_MS).await.unwrap();
    assert_eq!((again.issued, broker.issued()), (0, 1));
    let mut guard = cell.lock().unwrap();
    assert_eq!(guard.actor(&a).unwrap().presence(), Presence::Detached { since_ms: NOW_MS });
    assert_eq!(guard.attach(&a).unwrap().brokers, vec![Broker::Kiwoom]);
    guard.attach(&a);
    assert!(guard.attach(&tenant(2, CELL)).is_none());
    assert_eq!(guard.actor(&a).unwrap().presence(), Presence::Attached { connections: 2 });
    guard.detach(&a, NOW_MS);
    assert_eq!(guard.actor(&a).unwrap().presence(), Presence::Attached { connections: 1 });
    guard.detach(&a, NOW_MS + 5);
    assert_eq!(guard.actor(&a).unwrap().presence(), Presence::Detached { since_ms: NOW_MS + 5 });
    guard.detach(&a, NOW_MS + 9);
    assert_eq!(guard.actor(&a).unwrap().presence(), Presence::Detached { since_ms: NOW_MS + 5 });
}

#[tokio::test]
async fn a_new_key_set_replaces_the_actor_and_its_leases() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "old")]), NOW_MS).await.unwrap();
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "new")]), NOW_MS).await.unwrap();
    assert_eq!(leases.holder(LeaseKey::of(&key(Broker::Kiwoom, "old").fingerprint())), None);
    assert_eq!(cell.lock().unwrap().actor(&a).unwrap().fingerprints(), vec![key(Broker::Kiwoom, "new").fingerprint()]);
    connect(&cell, &broker, &tenant(2, CELL), bundle(vec![key(Broker::Kiwoom, "old")]), NOW_MS).await.unwrap();
}

#[tokio::test]
async fn the_grace_period_ends_the_actor_and_frees_its_key() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
    {
        let mut guard = cell.lock().unwrap();
        guard.detach(&a, NOW_MS);
        assert!(guard.tick(NOW_MS + DEFAULT_GRACE_MS - 1).is_empty());
        assert!(guard.actor(&a).is_some());
        assert_eq!(guard.tick(NOW_MS + DEFAULT_GRACE_MS), vec![a.account()]);
        assert!(guard.actor(&a).is_none());
    }
    assert!(leases.is_empty());
    connect(&cell, &broker, &tenant(2, CELL), bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS + DEFAULT_GRACE_MS).await.unwrap();
}

#[tokio::test]
async fn reattaching_inside_the_grace_period_keeps_the_actor() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
    cell.lock().unwrap().detach(&a, NOW_MS);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS + 60_000).await.unwrap();
    cell.lock().unwrap().attach(&a).unwrap();
    assert!(cell.lock().unwrap().tick(NOW_MS + 10 * DEFAULT_GRACE_MS).is_empty());
    assert_eq!(broker.issued(), 1);
}

#[tokio::test]
async fn a_market_close_lease_keeps_a_detached_actor_until_the_close() {
    let ten_kst = market_close_on(NOW_MS) - (5 * 3_600_000 + 30 * 60_000);
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), ten_kst).await.unwrap();
    let mut guard = cell.lock().unwrap();
    guard.handle(&a, request(GatewayCall::Lease { until: LeaseUntil::MarketClose }));
    guard.detach(&a, ten_kst);
    assert!(guard.tick(ten_kst + DEFAULT_GRACE_MS).is_empty());
    assert!(guard.tick(market_close_on(ten_kst) - 1).is_empty());
    assert_eq!(guard.tick(market_close_on(ten_kst)).len(), 1);
}

#[test]
fn the_market_close_is_15_30_kst_on_the_same_day() {
    let close = market_close_on(NOW_MS);
    assert_eq!((close + 9 * 3_600_000).rem_euclid(86_400_000), 15 * 3_600_000 + 30 * 60_000);
    assert!(close - NOW_MS < 86_400_000);
    assert_eq!(market_close_on(close - 1), close);
    assert_eq!(market_close_on(close + 1), close);
}

#[tokio::test]
async fn a_late_market_close_lease_falls_back_to_the_grace_period() {
    let after_close = market_close_on(NOW_MS) + 3_600_000;
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), after_close).await.unwrap();
    let mut guard = cell.lock().unwrap();
    guard.handle(&a, request(GatewayCall::Lease { until: LeaseUntil::MarketClose }));
    guard.detach(&a, after_close);
    assert_eq!(guard.tick(after_close + DEFAULT_GRACE_MS).len(), 1);
}

#[tokio::test]
async fn revoking_ends_the_actor_at_once() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
    assert!(cell.lock().unwrap().revoke(a.account()));
    assert!(cell.lock().unwrap().actor(&a).is_none());
    assert!(leases.is_empty());
    assert!(!cell.lock().unwrap().revoke(a.account()));
}

#[tokio::test]
async fn a_kiwoom_actor_keeps_only_the_token_and_a_kis_actor_keeps_its_secret() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    let (kiwoom, kis) = (key(Broker::Kiwoom, "kw"), key(Broker::Kis, "ks"));
    let connected = connect(&cell, &broker, &a, bundle(vec![kiwoom.clone(), kis.clone()]), NOW_MS).await.unwrap();
    assert_eq!(connected.issued, 2);
    assert_eq!(connected.reply.brokers, vec![Broker::Kiwoom, Broker::Kis]);
    assert!(!connected.reply.order_switch);
    let returned: Vec<_> = connected.token_return.tokens.iter().map(|token| (token.key_fingerprint, token.access_token.expose().to_owned())).collect();
    assert_eq!(returned, vec![(kiwoom.fingerprint(), "SYNTH-TOKEN-0-kw".to_owned()), (kis.fingerprint(), "SYNTH-TOKEN-1-ks".to_owned())]);

    let guard = cell.lock().unwrap();
    let actor = guard.actor(&a).unwrap();
    assert_eq!(actor.holds_app_secret(&kiwoom.fingerprint()), Some(false));
    assert!(actor.kis_credentials(&kiwoom.fingerprint()).is_none());
    assert_eq!(actor.access_token(&kiwoom.fingerprint()).unwrap().expose(), "SYNTH-TOKEN-0-kw");
    assert_eq!(actor.holds_app_secret(&kis.fingerprint()), Some(true));
    let (app_key, app_secret, approval) = actor.kis_credentials(&kis.fingerprint()).unwrap();
    assert_eq!((app_key.expose(), app_secret.expose(), approval.map(SecretText::expose)), ("SYNTH-APPKEY-ks", "SYNTH-SECRET-ks", Some("SYNTH-APPROVAL-1")));
}

#[tokio::test]
async fn a_token_from_the_vault_is_used_without_issuing_and_a_nearly_expired_one_is_replaced() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let kiwoom = key(Broker::Kiwoom, "kw");
    let a = tenant(1, CELL);
    let stored = |expires_at: i64| {
        let access_token = SecretText::new("SYNTH-VAULT-TOKEN".to_owned());
        let proof = gateway_secret().prove(a.account(), Broker::Kiwoom, &kiwoom.fingerprint(), &access_token, None, expires_at);
        BrokerToken { broker: Broker::Kiwoom, key_fingerprint: kiwoom.fingerprint(), access_token, approval_key: None, expires_at, proof }
    };
    let fresh = connect(&cell, &broker, &a, KeyBundle { tokens: vec![stored(NOW_SECS + 3_600)], ..bundle(vec![kiwoom.clone()]) }, NOW_MS).await.unwrap();
    assert_eq!((fresh.issued, broker.issued()), (0, 0));
    assert!(fresh.token_return.tokens.is_empty());
    assert_eq!(cell.lock().unwrap().actor(&a).unwrap().access_token(&kiwoom.fingerprint()).unwrap().expose(), "SYNTH-VAULT-TOKEN");
    assert!(cell.lock().unwrap().revoke(a.account()));

    let stale = connect(&cell, &broker, &a, KeyBundle { tokens: vec![stored(NOW_SECS + TOKEN_REUSE_MARGIN_SECS)], ..bundle(vec![kiwoom.clone()]) }, NOW_MS).await.unwrap();
    assert_eq!((stale.issued, broker.issued()), (1, 1));
}

#[tokio::test]
async fn a_failed_issue_leaves_no_actor_and_no_lease() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    *broker.fail.lock().unwrap() = Some(BrokerFailure::Rejected { code: GatewayErrorCode::AuthBlocked, refusal: Some(contract::gateway::BrokerRefusal::KeyRejected) });
    let a = tenant(1, CELL);
    let failed = connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k"), key(Broker::Kis, "s")]), NOW_MS).await;
    assert_eq!(failed.unwrap_err(), ConnectError::Broker { code: GatewayErrorCode::AuthBlocked, refusal: Some(contract::gateway::BrokerRefusal::KeyRejected) });
    assert!(leases.is_empty());
    assert!(cell.lock().unwrap().is_empty());
    *broker.fail.lock().unwrap() = None;
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
}

#[tokio::test]
async fn a_connect_dropped_while_issuing_releases_its_reservation() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let hanging = SyntheticBroker { hang: true, ..SyntheticBroker::default() };
    let a = tenant(1, CELL);
    let dropped = tokio::time::timeout(std::time::Duration::from_millis(10), connect(&cell, &hanging, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS)).await;
    assert!(dropped.is_err());
    assert!(leases.is_empty());
    connect(&cell, &SyntheticBroker::default(), &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
}

#[tokio::test]
async fn a_revoke_during_issue_wins() {
    let leases = MemoryLeases::default();
    let cell = Arc::new(cell_with(leases.clone(), CELL));
    let broker = Arc::new(SyntheticBroker::default());
    let a = tenant(1, CELL);
    *broker.fail.lock().unwrap() = None;
    let gate = Arc::new(tokio::sync::Notify::new());
    let gated = Gated(broker.clone(), gate.clone());
    let pending = connect(&cell, &gated, &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS);
    let revoke = async {
        tokio::task::yield_now().await;
        assert!(cell.lock().unwrap().revoke(a.account()));
        gate.notify_one();
    };
    let (result, ()) = tokio::join!(pending, revoke);
    assert_eq!(result.unwrap_err(), ConnectError::Revoked);
    assert!(leases.is_empty());
    assert!(cell.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_full_cell_refuses_new_actors_but_not_returning_ones() {
    let cell = Mutex::new(Cell::new(CellConfig { capacity: 2, ..CellConfig::new(CELL) }, MemoryLeases::default(), gateway_secret()));
    let broker = SyntheticBroker::default();
    connect(&cell, &broker, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "1")]), NOW_MS).await.unwrap();
    connect(&cell, &broker, &tenant(2, CELL), bundle(vec![key(Broker::Kiwoom, "2")]), NOW_MS).await.unwrap();
    assert_eq!(connect(&cell, &broker, &tenant(3, CELL), bundle(vec![key(Broker::Kiwoom, "3")]), NOW_MS).await.unwrap_err(), ConnectError::CellFull);
    connect(&cell, &broker, &tenant(2, CELL), bundle(vec![key(Broker::Kiwoom, "2")]), NOW_MS).await.unwrap();
}

#[tokio::test]
async fn a_ticket_for_another_cell_and_bad_key_bundles_are_refused() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    assert_eq!(connect(&cell, &broker, &tenant(1, CellId(4)), bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap_err(), ConnectError::WrongCell);
    assert_eq!(connect(&cell, &broker, &tenant(1, CELL), bundle(Vec::new()), NOW_MS).await.unwrap_err(), ConnectError::InvalidKeys);
    assert_eq!(connect(&cell, &broker, &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "k"), key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap_err(), ConnectError::InvalidKeys);
    assert_eq!(broker.issued(), 0);
}

#[tokio::test]
async fn requests_not_built_yet_say_unsupported() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let a = tenant(1, CELL);
    connect(&cell, &SyntheticBroker::default(), &a, bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
    let call: GatewayCall = serde_json::from_str(r#"{"type":"balance","target":{"broker":"kiwoom","brokerAccount":"12345678"}}"#).unwrap();
    assert_eq!(error_code(&cell.lock().unwrap().handle(&a, request(call))), Some(GatewayErrorCode::Unsupported));
}

#[test]
fn the_gateway_source_has_no_file_writes() {
    let sources = [
        include_str!("../src/lib.rs"),
        include_str!("../src/actor.rs"),
        include_str!("../src/broker.rs"),
        include_str!("../src/cell.rs"),
        include_str!("../src/lease.rs"),
        include_str!("../src/limit.rs"),
        include_str!("../src/envelope.rs"),
        include_str!("../src/proof.rs"),
        include_str!("../src/server.rs"),
        include_str!("../src/account.rs"),
        include_str!("../src/desk.rs"),
        include_str!("../src/live.rs"),
        include_str!("../src/watch.rs"),
        include_str!("../src/tenant.rs"),
        include_str!("../src/settings.rs"),
    ];
    for source in sources {
        for banned in ["std::fs", "fs::", "File::", "OpenOptions", "tempfile", "std::env", "println!", "eprintln!", "dbg!"] {
            assert!(!source.contains(banned), "{banned}");
        }
    }
}

struct Gated(Arc<SyntheticBroker>, Arc<tokio::sync::Notify>);

impl BrokerPort for Gated {
    async fn issue_token(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        self.1.notified().await;
        self.0.issue_token(key).await
    }
}

#[tokio::test]
async fn a_connect_revoked_while_issuing_cannot_free_the_lease_of_the_connect_after_it() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let gate = Arc::new(tokio::sync::Notify::new());
    let slow = Gated(Arc::new(SyntheticBroker::default()), gate.clone());
    let fast = SyntheticBroker::default();
    let a = tenant(1, CELL);
    let k = key(Broker::Kiwoom, "k");
    let stale = connect(&cell, &slow, &a, bundle(vec![k.clone()]), NOW_MS);
    let rest = async {
        tokio::task::yield_now().await;
        assert!(cell.lock().unwrap().revoke(a.account()));
        connect(&cell, &fast, &a, bundle(vec![k.clone()]), NOW_MS).await.unwrap();
        gate.notify_one();
    };
    let (stale, ()) = tokio::join!(stale, rest);
    assert_eq!(stale.unwrap_err(), ConnectError::Revoked);
    assert_eq!(cell.lock().unwrap().actor(&a).unwrap().access_token(&k.fingerprint()).unwrap().expose(), "SYNTH-TOKEN-0-k");
    assert_eq!(leases.holder(LeaseKey::of(&k.fingerprint())), Some(CELL));
    assert_eq!(connect(&cell, &fast, &tenant(2, CELL), bundle(vec![k.clone()]), NOW_MS).await.unwrap_err(), ConnectError::KeyInUse);
    assert!(cell.lock().unwrap().revoke(a.account()));
    assert!(leases.is_empty());
}

#[tokio::test]
async fn a_token_without_the_gateway_proof_or_for_another_account_is_not_trusted() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let k = key(Broker::Kiwoom, "victim");
    let forged = BrokerToken { broker: Broker::Kiwoom, key_fingerprint: k.fingerprint(), access_token: SecretText::new("SYNTH-FORGED".to_owned()), approval_key: None, expires_at: NOW_SECS + 86_400, proof: TokenProof::from_bytes([0; 32]) };
    let b = tenant(2, CELL);
    let connected = connect(&cell, &broker, &b, KeyBundle { tokens: vec![forged], ..bundle(vec![k.clone()]) }, NOW_MS).await.unwrap();
    assert_eq!(connected.issued, 1);
    assert!(cell.lock().unwrap().revoke(b.account()));

    let a = tenant(1, CELL);
    let first = connect(&cell, &broker, &a, bundle(vec![k.clone()]), NOW_MS).await.unwrap();
    let returned = first.token_return.tokens;
    assert!(cell.lock().unwrap().revoke(a.account()));
    let borrowed = connect(&cell, &broker, &b, KeyBundle { tokens: returned.clone(), ..bundle(vec![k.clone()]) }, NOW_MS).await.unwrap();
    assert_eq!(borrowed.issued, 1);
    assert!(cell.lock().unwrap().revoke(b.account()));
    let own = connect(&cell, &broker, &a, KeyBundle { tokens: returned, ..bundle(vec![k.clone()]) }, NOW_MS).await.unwrap();
    assert_eq!(own.issued, 0);
    assert_eq!(broker.issued(), 3);
}

#[tokio::test]
async fn a_failed_switch_to_new_keys_keeps_the_working_actor() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    let (a, b) = (tenant(1, CELL), tenant(2, CELL));
    let (mine, theirs, extra) = (key(Broker::Kiwoom, "mine"), key(Broker::Kiwoom, "theirs"), key(Broker::Kis, "extra"));
    connect(&cell, &broker, &a, bundle(vec![mine.clone()]), NOW_MS).await.unwrap();
    connect(&cell, &broker, &b, bundle(vec![theirs.clone()]), NOW_MS).await.unwrap();

    assert_eq!(connect(&cell, &broker, &a, bundle(vec![mine.clone(), theirs.clone()]), NOW_MS).await.unwrap_err(), ConnectError::KeyInUse);
    assert_eq!(cell.lock().unwrap().actor(&a).unwrap().fingerprints(), vec![mine.fingerprint()]);

    *broker.fail.lock().unwrap() = Some(BrokerFailure::Unavailable);
    assert!(connect(&cell, &broker, &a, bundle(vec![mine.clone(), extra.clone()]), NOW_MS).await.is_err());
    assert_eq!(cell.lock().unwrap().actor(&a).unwrap().fingerprints(), vec![mine.fingerprint()]);
    assert_eq!(leases.len(), 2);
    assert_eq!(leases.holder(LeaseKey::of(&extra.fingerprint())), None);

    *broker.fail.lock().unwrap() = None;
    connect(&cell, &broker, &a, bundle(vec![mine.clone(), extra.clone()]), NOW_MS).await.unwrap();
    assert_eq!(leases.len(), 3);
    connect(&cell, &broker, &a, bundle(vec![extra.clone()]), NOW_MS).await.unwrap();
    assert_eq!(leases.holder(LeaseKey::of(&mine.fingerprint())), None);
    assert_eq!(leases.holder(LeaseKey::of(&extra.fingerprint())), Some(CELL));
    assert_eq!(connect(&cell, &broker, &tenant(3, CELL), bundle(vec![extra.clone()]), NOW_MS).await.unwrap_err(), ConnectError::KeyInUse);
}

#[tokio::test]
async fn a_new_secret_for_the_same_app_key_replaces_the_actor() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    let old = key(Broker::Kis, "ks");
    let rotated = BrokerKey { app_secret: SecretText::new("SYNTH-SECRET-rotated".to_owned()), ..old.clone() };
    connect(&cell, &broker, &a, bundle(vec![old.clone()]), NOW_MS).await.unwrap();
    let again = connect(&cell, &broker, &a, bundle(vec![rotated.clone()]), NOW_MS).await.unwrap();
    assert_eq!(again.issued, 1);
    let guard = cell.lock().unwrap();
    let (_, secret, _) = guard.actor(&a).unwrap().kis_credentials(&old.fingerprint()).unwrap();
    assert_eq!(secret.expose(), "SYNTH-SECRET-rotated");
    assert_eq!(guard.actor(&a).unwrap().presence(), Presence::Detached { since_ms: NOW_MS });
}

#[tokio::test]
async fn a_detach_request_ends_only_the_callers_actor_and_frees_its_keys() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    let (a, b) = (tenant(1, CELL), tenant(2, CELL));
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "a")]), NOW_MS).await.unwrap();
    connect(&cell, &broker, &b, bundle(vec![key(Broker::Kiwoom, "b")]), NOW_MS).await.unwrap();
    let response = cell.lock().unwrap().handle(&a, request(GatewayCall::Detach));
    assert!(matches!(response.outcome, GatewayOutcome::Ok { reply: GatewayReply::Done }));
    assert!(cell.lock().unwrap().actor(&a).is_none());
    assert_eq!(leases.len(), 1);
}

#[tokio::test]
async fn keys_that_no_account_socket_ever_attaches_to_expire_after_the_grace_period() {
    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    connect(&cell, &SyntheticBroker::default(), &tenant(1, CELL), bundle(vec![key(Broker::Kiwoom, "k")]), NOW_MS).await.unwrap();
    assert!(cell.lock().unwrap().tick(NOW_MS + DEFAULT_GRACE_MS - 1).is_empty());
    assert_eq!(cell.lock().unwrap().tick(NOW_MS + DEFAULT_GRACE_MS).len(), 1);
    assert!(leases.is_empty());
}

#[tokio::test]
async fn switching_keys_while_a_socket_is_attached_keeps_the_socket_and_the_lease_choice() {
    let cell = cell_with(MemoryLeases::default(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "old")]), NOW_MS).await.unwrap();
    cell.lock().unwrap().attach(&a).unwrap();
    cell.lock().unwrap().handle(&a, request(GatewayCall::Lease { until: LeaseUntil::MarketClose }));
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "new")]), NOW_MS + 5).await.unwrap();
    let guard = cell.lock().unwrap();
    let actor = guard.actor(&a).unwrap();
    assert_eq!(actor.fingerprints(), vec![key(Broker::Kiwoom, "new").fingerprint()]);
    assert_eq!((actor.presence(), actor.lease()), (Presence::Attached { connections: 1 }, LeaseUntil::MarketClose));
    drop(guard);
    assert!(cell.lock().unwrap().tick(NOW_MS + 100 * DEFAULT_GRACE_MS).is_empty());
}
