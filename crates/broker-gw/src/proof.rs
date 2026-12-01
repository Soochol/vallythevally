use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint, BrokerToken, TokenProof};
use contract::secret::SecretText;
use contract::ticket::AccountId;
use ring::hmac;
use zeroize::Zeroize;

const TOKEN_PROOF_CONTEXT: &[u8] = b"tikk-token-proof-v1\0";
const KEY_DIGEST_CONTEXT: &[u8] = b"tikk-key-digest-v1\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyDigest([u8; 32]);

pub struct GatewaySecret(hmac::Key);

impl std::fmt::Debug for GatewaySecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("GatewaySecret(***)")
    }
}

fn push_text(input: &mut Vec<u8>, text: &str) {
    input.extend_from_slice(&(text.len() as u64).to_le_bytes());
    input.extend_from_slice(text.as_bytes());
}

impl GatewaySecret {
    pub fn from_seed(seed: &[u8; 32]) -> GatewaySecret {
        GatewaySecret(hmac::Key::new(hmac::HMAC_SHA256, seed))
    }

    fn mac(&self, mut input: Vec<u8>) -> [u8; 32] {
        let tag = hmac::sign(&self.0, &input);
        input.zeroize();
        let mut out = [0u8; 32];
        out.copy_from_slice(tag.as_ref());
        out
    }

    fn proof_input(account: AccountId, broker: Broker, fingerprint: &BrokerKeyFingerprint, access_token: &SecretText, approval_key: Option<&SecretText>, expires_at: i64) -> Vec<u8> {
        let mut input = Vec::with_capacity(160 + access_token.expose().len());
        input.extend_from_slice(TOKEN_PROOF_CONTEXT);
        input.extend_from_slice(account.as_bytes());
        input.push(broker.wire());
        input.extend_from_slice(fingerprint.as_bytes());
        input.extend_from_slice(&expires_at.to_le_bytes());
        push_text(&mut input, access_token.expose());
        match approval_key {
            Some(approval) => {
                input.push(1);
                push_text(&mut input, approval.expose());
            }
            None => input.push(0),
        }
        input
    }

    pub fn prove(&self, account: AccountId, broker: Broker, fingerprint: &BrokerKeyFingerprint, access_token: &SecretText, approval_key: Option<&SecretText>, expires_at: i64) -> TokenProof {
        TokenProof::from_bytes(self.mac(Self::proof_input(account, broker, fingerprint, access_token, approval_key, expires_at)))
    }

    pub fn verify(&self, account: AccountId, token: &BrokerToken) -> bool {
        let mut input = Self::proof_input(account, token.broker, &token.key_fingerprint, &token.access_token, token.approval_key.as_ref(), token.expires_at);
        let ok = hmac::verify(&self.0, &input, token.proof.as_bytes()).is_ok();
        input.zeroize();
        ok
    }

    pub fn key_digest(&self, key: &BrokerKey) -> KeyDigest {
        let mut input = Vec::with_capacity(64);
        input.extend_from_slice(KEY_DIGEST_CONTEXT);
        input.push(key.broker.wire());
        push_text(&mut input, key.app_key.expose());
        push_text(&mut input, key.app_secret.expose());
        push_text(&mut input, key.hts_id.as_deref().unwrap_or(""));
        push_text(&mut input, key.account_no.as_ref().map_or("", |account| account.as_str()));
        push_text(&mut input, &key.label);
        KeyDigest(self.mac(input))
    }
}
