mod common;

use broker_gw::*;
use common::*;
use contract::envelope::{RecipientKeyId, SealPurpose, SealedEnvelope};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    ticket: String,
    keys_envelope: String,
    tokens_envelope: String,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!("../../../web/src/vault/hpke.fixture.json")).unwrap()
}

#[test]
fn the_gateway_opens_a_key_envelope_sealed_by_the_browser_vault() {
    let fixture = fixture();
    let ctx = TenantCtx::from_ticket(&signer().public_key(), &fixture.ticket, CELL, NOW_SECS).unwrap();
    let key = GatewayKey::derive(RecipientKeyId(9), &[52; 32]);
    let envelope = SealedEnvelope::from_base64url(&fixture.keys_envelope).unwrap();
    let bundle = open_keys(&key, &ReplayGuard::default(), &envelope.to_bytes().unwrap(), &ctx, NOW_SECS).unwrap();
    assert_eq!((bundle.keys[0].label.as_str(), bundle.keys[0].app_key.expose(), bundle.keys[0].app_secret.expose()), ("fixture", "SYNTH-APPKEY-fixture", "SYNTH-SECRET-fixture"));
    assert_eq!(open_keys(&key, &ReplayGuard::default(), &envelope.to_bytes().unwrap(), &tenant(2, CELL), NOW_SECS).unwrap_err(), EnvelopeRejection::Undecryptable);
}

#[test]
fn the_token_envelope_given_to_the_browser_vault_is_a_tokens_to_vault_envelope() {
    let envelope = SealedEnvelope::from_base64url(&fixture().tokens_envelope).unwrap();
    assert_eq!(envelope.purpose, SealPurpose::TokensToVault);
    assert_eq!(envelope.recipient, contract::envelope::VAULT_RECIPIENT);
}
