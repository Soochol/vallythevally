mod common;

use broker_gw::*;
use common::sealing::*;
use common::*;
use contract::Broker;
use contract::envelope::{EnvelopeError, RecipientKeyId, SealPurpose, TokenReturn};
use contract::secret::SecretText;

const SEED: [u8; 32] = [21; 32];
const VAULT_SEED: [u8; 32] = [22; 32];

fn gateway_key() -> GatewayKey {
    GatewayKey::derive(RecipientKeyId(5), &SEED)
}

fn sealed_for(ctx: &TenantCtx, nonce: u8, expires_at: i64) -> Vec<u8> {
    let key = gateway_key();
    let bundle = contract::envelope::KeyBundle { token_return_key: vault_return_key(&VAULT_SEED), ..bundle(vec![common::key(Broker::Kiwoom, "k")]) };
    seal_keys(&bundle, &key.public_key(), key.recipient(), ctx, expires_at, [nonce; 16]).to_bytes().unwrap()
}

#[test]
fn a_sealed_key_bundle_opens_once_for_its_own_account_and_device() {
    let key = gateway_key();
    let a = tenant(1, CELL);
    let guard = ReplayGuard::default();
    let bytes = sealed_for(&a, 1, NOW_SECS + 60);
    let bundle = open_keys(&key, &guard, &bytes, &a, NOW_SECS).unwrap();
    assert_eq!(bundle.keys[0].app_secret.expose(), "SYNTH-SECRET-k");
    assert_eq!(bundle.token_return_key, vault_return_key(&VAULT_SEED));
    assert_eq!(open_keys(&key, &guard, &bytes, &a, NOW_SECS + 1).unwrap_err(), EnvelopeRejection::Replayed);
}

#[test]
fn another_accounts_ticket_cannot_open_the_envelope() {
    let key = gateway_key();
    let guard = ReplayGuard::default();
    let bytes = sealed_for(&tenant(1, CELL), 2, NOW_SECS + 60);
    assert_eq!(open_keys(&key, &guard, &bytes, &tenant(2, CELL), NOW_SECS).unwrap_err(), EnvelopeRejection::Undecryptable);
    assert!(guard.is_empty());
    assert!(open_keys(&key, &guard, &bytes, &tenant(1, CELL), NOW_SECS).is_ok());
}

#[test]
fn expired_far_future_or_misaddressed_envelopes_are_refused() {
    let a = tenant(1, CELL);
    let guard = ReplayGuard::default();
    let key = gateway_key();
    assert_eq!(open_keys(&key, &guard, &sealed_for(&a, 3, NOW_SECS), &a, NOW_SECS).unwrap_err(), EnvelopeRejection::Envelope(EnvelopeError::Expired));
    assert_eq!(open_keys(&key, &guard, &sealed_for(&a, 4, NOW_SECS + 121), &a, NOW_SECS).unwrap_err(), EnvelopeRejection::Envelope(EnvelopeError::LifetimeTooLong));
    let other = GatewayKey::derive(RecipientKeyId(6), &[23; 32]);
    assert_eq!(open_keys(&other, &guard, &sealed_for(&a, 5, NOW_SECS + 60), &a, NOW_SECS).unwrap_err(), EnvelopeRejection::WrongRecipient);
    let rotated = GatewayKey::derive(RecipientKeyId(5), &[24; 32]);
    assert_eq!(open_keys(&rotated, &guard, &sealed_for(&a, 6, NOW_SECS + 60), &a, NOW_SECS).unwrap_err(), EnvelopeRejection::Undecryptable);
    assert!(matches!(open_keys(&key, &guard, b"not an envelope", &a, NOW_SECS).unwrap_err(), EnvelopeRejection::Envelope(EnvelopeError::Malformed(_))));
    let mut tampered = sealed_for(&a, 7, NOW_SECS + 60);
    *tampered.last_mut().unwrap() ^= 1;
    assert_eq!(open_keys(&key, &guard, &tampered, &a, NOW_SECS).unwrap_err(), EnvelopeRejection::Undecryptable);
    assert!(guard.is_empty());
}

#[test]
fn a_tokens_to_vault_envelope_is_not_accepted_as_keys() {
    let a = tenant(1, CELL);
    let tokens = TokenReturn { tokens: Vec::new() };
    let sealed = seal_tokens(&tokens, &vault_return_key(&VAULT_SEED), &a, NOW_SECS).unwrap();
    assert_eq!(sealed.purpose, SealPurpose::TokensToVault);
    let guard = ReplayGuard::default();
    assert_eq!(open_keys(&gateway_key(), &guard, &sealed.to_bytes().unwrap(), &a, NOW_SECS).unwrap_err(), EnvelopeRejection::Envelope(EnvelopeError::WrongPurpose));
}

#[test]
fn returned_tokens_open_only_with_the_vault_key_and_the_same_account() {
    let a = tenant(1, CELL);
    let k = common::key(Broker::Kiwoom, "k");
    let proof = gateway_secret().prove(a.account(), Broker::Kiwoom, &k.fingerprint(), &SecretText::new("SYNTH-TOKEN".to_owned()), None, NOW_SECS + 3600);
    let tokens = TokenReturn { tokens: vec![contract::envelope::BrokerToken { broker: Broker::Kiwoom, key_fingerprint: k.fingerprint(), access_token: SecretText::new("SYNTH-TOKEN".to_owned()), approval_key: None, expires_at: NOW_SECS + 3600, proof }] };
    let sealed = seal_tokens(&tokens, &vault_return_key(&VAULT_SEED), &a, NOW_SECS).unwrap();
    assert!(!String::from_utf8_lossy(&sealed.to_bytes().unwrap()).contains("SYNTH-TOKEN"));
    assert_eq!(open_tokens(&VAULT_SEED, &sealed, &a), Some(tokens));
    assert_eq!(open_tokens(&VAULT_SEED, &sealed, &tenant(2, CELL)), None);
    assert_eq!(open_tokens(&[25; 32], &sealed, &a), None);
}

#[test]
fn the_replay_guard_forgets_nonces_once_their_envelope_expires() {
    let a = tenant(1, CELL);
    let key = gateway_key();
    let guard = ReplayGuard::default();
    open_keys(&key, &guard, &sealed_for(&a, 8, NOW_SECS + 60), &a, NOW_SECS).unwrap();
    assert_eq!(guard.len(), 1);
    open_keys(&key, &guard, &sealed_for(&a, 9, NOW_SECS + 120), &a, NOW_SECS + 60).unwrap();
    assert_eq!(guard.len(), 1);
}

#[test]
fn the_once_set_forgets_in_expiry_order_without_scanning_live_entries() {
    let set: OnceSet<u32> = OnceSet::default();
    assert!(set.admit(1, 100, 0));
    assert!(set.admit(2, 50, 0));
    assert!(!set.admit(1, 100, 10));
    assert!(set.admit(3, 200, 50));
    assert_eq!(set.len(), 2);
    assert!(set.admit(2, 300, 60));
    assert!(set.admit(1, 300, 100));
    assert_eq!(set.len(), 3);
}
