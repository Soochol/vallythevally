use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;

use contract::accumulate::LeaseBundle;
use contract::device::DeviceKeyFingerprint;
use contract::ticket::AccountId;
use contract::envelope::{ENVELOPE_MAX_LIFETIME_SECS, EnvelopeError, EnvelopeNonce, GatewayPublicKey, HPKE_ENC_BYTES, KeyBundle, RecipientKeyId, SealPurpose, SealedEnvelope, TokenReturn, VAULT_RECIPIENT, VaultReturnKey};
use hpke::aead::AesGcm256;
use hpke::kdf::HkdfSha256;
use hpke::kem::DhP256HkdfSha256;
use hpke::{Deserializable, Kem, OpModeR, OpModeS, Serializable};
use ring::rand::{SecureRandom, SystemRandom};
use zeroize::Zeroize;

use crate::tenant::TenantCtx;

type Suite = DhP256HkdfSha256;
type PrivateKey = <Suite as Kem>::PrivateKey;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvelopeRejection {
    Envelope(EnvelopeError),
    WrongRecipient,
    Replayed,
    Undecryptable,
    InvalidKeys,
}

pub struct GatewayKey {
    recipient: RecipientKeyId,
    private: PrivateKey,
    public: GatewayPublicKey,
}

impl std::fmt::Debug for GatewayKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GatewayKey").field("recipient", &self.recipient).field("public", &self.public).finish_non_exhaustive()
    }
}

impl GatewayKey {
    pub fn derive(recipient: RecipientKeyId, seed: &[u8; 32]) -> GatewayKey {
        let (private, public) = Suite::derive_keypair(seed);
        let mut bytes = [0u8; HPKE_ENC_BYTES];
        bytes.copy_from_slice(&public.to_bytes());
        GatewayKey { recipient, private, public: GatewayPublicKey::from_bytes(bytes) }
    }

    pub fn recipient(&self) -> RecipientKeyId {
        self.recipient
    }

    pub fn public_key(&self) -> GatewayPublicKey {
        self.public
    }
}

type Seen<K> = (HashSet<K>, BTreeMap<i64, Vec<K>>);

#[derive(Debug)]
pub struct OnceSet<K: std::hash::Hash + Eq + Copy> {
    inner: Mutex<Seen<K>>,
}

impl<K: std::hash::Hash + Eq + Copy> Default for OnceSet<K> {
    fn default() -> Self {
        OnceSet { inner: Mutex::new((HashSet::new(), BTreeMap::new())) }
    }
}

impl<K: std::hash::Hash + Eq + Copy> OnceSet<K> {
    pub fn admit(&self, key: K, expires_at: i64, now_secs: i64) -> bool {
        let mut guard = self.inner.lock().expect("한 번 쓰기 표 잠금");
        let (seen, by_expiry) = &mut *guard;
        while let Some(entry) = by_expiry.first_entry() {
            if *entry.key() > now_secs {
                break;
            }
            for gone in entry.remove() {
                seen.remove(&gone);
            }
        }
        if !seen.insert(key) {
            return false;
        }
        by_expiry.entry(expires_at).or_default().push(key);
        true
    }

    pub fn len(&self) -> usize {
        self.inner.lock().expect("한 번 쓰기 표 잠금").0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

pub type ReplayGuard = OnceSet<EnvelopeNonce>;

pub fn open_keys(key: &GatewayKey, guard: &ReplayGuard, bytes: &[u8], ctx: &TenantCtx, now_secs: i64) -> Result<KeyBundle, EnvelopeRejection> {
    let envelope = SealedEnvelope::from_bytes(bytes).map_err(EnvelopeRejection::Envelope)?;
    envelope.check(SealPurpose::KeysToGateway, now_secs).map_err(EnvelopeRejection::Envelope)?;
    if envelope.recipient != key.recipient {
        return Err(EnvelopeRejection::WrongRecipient);
    }
    let encapped = <Suite as Kem>::EncappedKey::from_bytes(&envelope.enc).map_err(|_| EnvelopeRejection::Undecryptable)?;
    let aad = envelope.aad(ctx.account(), ctx.device_key());
    let mut plaintext = hpke::single_shot_open::<AesGcm256, HkdfSha256, Suite>(&OpModeR::Base, &key.private, &encapped, SealPurpose::KeysToGateway.hpke_info(), &envelope.ciphertext, &aad).map_err(|_| EnvelopeRejection::Undecryptable)?;
    if !guard.admit(envelope.nonce, envelope.expires_at, now_secs) {
        plaintext.zeroize();
        return Err(EnvelopeRejection::Replayed);
    }
    let bundle = serde_json::from_slice::<KeyBundle>(&plaintext);
    plaintext.zeroize();
    let bundle = bundle.map_err(|_| EnvelopeRejection::InvalidKeys)?;
    bundle.validate().map_err(|_| EnvelopeRejection::InvalidKeys)?;
    Ok(bundle)
}

pub fn open_lease(key: &GatewayKey, envelope: &SealedEnvelope, account: AccountId, device_key: DeviceKeyFingerprint, now_secs: i64) -> Result<LeaseBundle, EnvelopeRejection> {
    envelope.check(SealPurpose::LeaseToGateway, now_secs).map_err(EnvelopeRejection::Envelope)?;
    if envelope.recipient != key.recipient {
        return Err(EnvelopeRejection::WrongRecipient);
    }
    let encapped = <Suite as Kem>::EncappedKey::from_bytes(&envelope.enc).map_err(|_| EnvelopeRejection::Undecryptable)?;
    let aad = envelope.aad(account, device_key);
    let mut plaintext = hpke::single_shot_open::<AesGcm256, HkdfSha256, Suite>(&OpModeR::Base, &key.private, &encapped, SealPurpose::LeaseToGateway.hpke_info(), &envelope.ciphertext, &aad).map_err(|_| EnvelopeRejection::Undecryptable)?;
    let bundle = serde_json::from_slice::<LeaseBundle>(&plaintext);
    plaintext.zeroize();
    bundle.ok().filter(LeaseBundle::valid).ok_or(EnvelopeRejection::InvalidKeys)
}

pub fn seal_tokens(tokens: &TokenReturn, to: &VaultReturnKey, ctx: &TenantCtx, now_secs: i64) -> Option<SealedEnvelope> {
    let recipient = <Suite as Kem>::PublicKey::from_bytes(to.as_bytes()).ok()?;
    let mut nonce = [0u8; 16];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let mut envelope = SealedEnvelope { purpose: SealPurpose::TokensToVault, recipient: VAULT_RECIPIENT, expires_at: now_secs + ENVELOPE_MAX_LIFETIME_SECS, nonce: EnvelopeNonce::from_bytes(nonce), enc: [0; HPKE_ENC_BYTES], ciphertext: Vec::new() };
    let aad = envelope.aad(ctx.account(), ctx.device_key());
    let mut plaintext = serde_json::to_vec(tokens).ok()?;
    let sealed = hpke::single_shot_seal::<AesGcm256, HkdfSha256, Suite>(&OpModeS::Base, &recipient, SealPurpose::TokensToVault.hpke_info(), &plaintext, &aad);
    plaintext.zeroize();
    let (encapped, ciphertext) = sealed.ok()?;
    envelope.enc.copy_from_slice(&encapped.to_bytes());
    envelope.ciphertext = ciphertext;
    Some(envelope)
}
