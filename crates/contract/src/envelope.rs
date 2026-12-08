#[cfg(feature = "sign")]
use std::collections::HashSet;
use std::fmt;

#[cfg(feature = "sign")]
use ring::digest::{SHA256, digest};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Broker;
#[cfg(feature = "sign")]
use crate::broker_profile::KeyField;
use crate::device::DeviceKeyFingerprint;
use crate::secret::SecretText;
use crate::ticket::AccountId;
use crate::wire::{DecodeError, EncodeError, Reader, Writer, base64url_bytes};

pub const ENVELOPE_VERSION: u8 = 1;
pub const HPKE_KEM_DHKEM_P256_HKDF_SHA256: u16 = 0x0010;
pub const HPKE_KDF_HKDF_SHA256: u16 = 0x0001;
pub const HPKE_AEAD_AES_256_GCM: u16 = 0x0002;
pub const HPKE_ENC_BYTES: usize = 65;
pub const ENVELOPE_MAX_LIFETIME_SECS: i64 = 120;
pub const LEASE_MAX_LIFETIME_SECS: i64 = 90 * 24 * 60 * 60;
pub const ENVELOPE_MAX_CIPHERTEXT_BYTES: usize = 16 * 1024;
pub const ENVELOPE_HEADER_BYTES: usize = 1 + 1 + 2 + 2 + 2 + 4 + 8 + 16 + HPKE_ENC_BYTES + 4;
pub const MAX_BROKER_KEYS: usize = 10;
pub const BROKER_KEY_LABEL_MAX_CHARS: usize = 20;
pub const HTS_ID_MAX_CHARS: usize = 16;
const AAD_CONTEXT: &[u8] = b"tikk-envelope-aad-v1\0";
#[cfg(feature = "sign")]
const BROKER_KEY_CONTEXT: &[u8] = b"tikk-broker-key-v1\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SealPurpose {
    KeysToGateway,
    TokensToVault,
    LeaseToGateway,
}

impl SealPurpose {
    pub const fn wire(self) -> u8 {
        match self {
            SealPurpose::KeysToGateway => 1,
            SealPurpose::TokensToVault => 2,
            SealPurpose::LeaseToGateway => 3,
        }
    }

    pub const fn max_lifetime_secs(self) -> i64 {
        match self {
            SealPurpose::LeaseToGateway => LEASE_MAX_LIFETIME_SECS,
            SealPurpose::KeysToGateway | SealPurpose::TokensToVault => ENVELOPE_MAX_LIFETIME_SECS,
        }
    }

    pub const fn hpke_info(self) -> &'static [u8] {
        match self {
            SealPurpose::KeysToGateway => b"tikk-envelope-v1 keys-to-gateway",
            SealPurpose::TokensToVault => b"tikk-envelope-v1 tokens-to-vault",
            SealPurpose::LeaseToGateway => b"tikk-envelope-v1 lease-to-gateway",
        }
    }

    fn from_wire(value: u8) -> Result<Self, DecodeError> {
        match value {
            1 => Ok(SealPurpose::KeysToGateway),
            2 => Ok(SealPurpose::TokensToVault),
            3 => Ok(SealPurpose::LeaseToGateway),
            _ => Err(DecodeError::UnknownTag { field: "purpose", value }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EnvelopeNonce([u8; 16]);

base64url_bytes!(EnvelopeNonce, 16, "nonce");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(transparent)]
#[ts(export, export_to = "contract/")]
pub struct RecipientKeyId(pub u32);

pub const VAULT_RECIPIENT: RecipientKeyId = RecipientKeyId(0);
const GATEWAY_KEY_CONTEXT: &[u8] = b"tikk-gateway-key-v1\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GatewayPublicKey([u8; HPKE_ENC_BYTES]);

base64url_bytes!(GatewayPublicKey, 65, "publicKey");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RootPublicKey([u8; HPKE_ENC_BYTES]);

base64url_bytes!(RootPublicKey, 65, "rootPublicKey");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RootSignature([u8; 64]);

base64url_bytes!(RootSignature, 64, "signature");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct GatewayKeyCertificate {
    pub recipient: RecipientKeyId,
    #[ts(type = "string")]
    pub public_key: GatewayPublicKey,
    #[ts(type = "number")]
    pub not_after: i64,
    #[ts(type = "string")]
    pub signature: RootSignature,
}

impl GatewayKeyCertificate {
    pub fn signing_input(recipient: RecipientKeyId, public_key: &GatewayPublicKey, not_after: i64) -> Vec<u8> {
        let mut out = Vec::with_capacity(GATEWAY_KEY_CONTEXT.len() + 4 + HPKE_ENC_BYTES + 8);
        let mut w = Writer(&mut out);
        w.bytes(GATEWAY_KEY_CONTEXT);
        w.u32(recipient.0);
        w.bytes(public_key.as_bytes());
        w.i64(not_after);
        out
    }

    #[cfg(feature = "sign")]
    pub fn verify(&self, root: &RootPublicKey, now: i64) -> bool {
        let signed = GatewayKeyCertificate::signing_input(self.recipient, &self.public_key, self.not_after);
        now < self.not_after && ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_FIXED, root.as_bytes()).verify(&signed, self.signature.as_bytes()).is_ok()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvelopeError {
    Malformed(DecodeError),
    UnsupportedSuite,
    WrongPurpose,
    Expired,
    LifetimeTooLong,
}

impl fmt::Display for EnvelopeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            EnvelopeError::Malformed(error) => write!(f, "봉투 형식이 틀렸다: {error}"),
            EnvelopeError::UnsupportedSuite => f.write_str("봉투 HPKE 묶음이 다르다"),
            EnvelopeError::WrongPurpose => f.write_str("봉투 용도가 다르다"),
            EnvelopeError::Expired => f.write_str("봉투가 만료됐다"),
            EnvelopeError::LifetimeTooLong => f.write_str("봉투 만료 시각이 너무 멀다"),
        }
    }
}

impl std::error::Error for EnvelopeError {}

impl From<DecodeError> for EnvelopeError {
    fn from(error: DecodeError) -> Self {
        EnvelopeError::Malformed(error)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SealedEnvelope {
    pub purpose: SealPurpose,
    pub recipient: RecipientKeyId,
    pub expires_at: i64,
    pub nonce: EnvelopeNonce,
    pub enc: [u8; HPKE_ENC_BYTES],
    pub ciphertext: Vec<u8>,
}

impl SealedEnvelope {
    pub fn to_bytes(&self) -> Result<Vec<u8>, EncodeError> {
        if self.ciphertext.len() > ENVELOPE_MAX_CIPHERTEXT_BYTES {
            return Err(EncodeError::TooMany { field: "ciphertext", count: self.ciphertext.len(), max: ENVELOPE_MAX_CIPHERTEXT_BYTES });
        }
        let mut out = Vec::with_capacity(ENVELOPE_HEADER_BYTES + self.ciphertext.len());
        let mut w = Writer(&mut out);
        w.u8(ENVELOPE_VERSION);
        w.u8(self.purpose.wire());
        w.u16(HPKE_KEM_DHKEM_P256_HKDF_SHA256);
        w.u16(HPKE_KDF_HKDF_SHA256);
        w.u16(HPKE_AEAD_AES_256_GCM);
        w.u32(self.recipient.0);
        w.i64(self.expires_at);
        w.bytes(self.nonce.as_bytes());
        w.bytes(&self.enc);
        w.u32(self.ciphertext.len() as u32);
        w.bytes(&self.ciphertext);
        Ok(out)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<SealedEnvelope, EnvelopeError> {
        let mut r = Reader::new(bytes);
        let version = r.u8()?;
        if version != ENVELOPE_VERSION {
            return Err(DecodeError::UnknownVersion(version).into());
        }
        let purpose = SealPurpose::from_wire(r.u8()?)?;
        if (r.u16()?, r.u16()?, r.u16()?) != (HPKE_KEM_DHKEM_P256_HKDF_SHA256, HPKE_KDF_HKDF_SHA256, HPKE_AEAD_AES_256_GCM) {
            return Err(EnvelopeError::UnsupportedSuite);
        }
        let recipient = RecipientKeyId(r.u32()?);
        let expires_at = r.i64()?;
        let nonce = EnvelopeNonce::from_bytes(r.array()?);
        let enc: [u8; HPKE_ENC_BYTES] = r.array()?;
        let length = r.u32()? as usize;
        if length > ENVELOPE_MAX_CIPHERTEXT_BYTES {
            return Err(DecodeError::TooMany { field: "ciphertext", count: length, max: ENVELOPE_MAX_CIPHERTEXT_BYTES }.into());
        }
        let ciphertext = r.take(length)?.to_vec();
        r.finish()?;
        Ok(SealedEnvelope { purpose, recipient, expires_at, nonce, enc, ciphertext })
    }

    pub fn to_base64url(&self) -> Result<String, EncodeError> {
        self.to_bytes().map(|bytes| crate::wire::encode_base64url(&bytes))
    }

    pub fn from_base64url(text: &str) -> Result<SealedEnvelope, EnvelopeError> {
        SealedEnvelope::from_bytes(&crate::wire::decode_base64url(text, "envelope")?)
    }

    pub fn aad(&self, account: AccountId, device_key: DeviceKeyFingerprint) -> Vec<u8> {
        let mut out = Vec::with_capacity(AAD_CONTEXT.len() + 1 + 4 + 16 + 32 + 8 + 16);
        let mut w = Writer(&mut out);
        w.bytes(AAD_CONTEXT);
        w.u8(self.purpose.wire());
        w.u32(self.recipient.0);
        w.bytes(account.as_bytes());
        w.bytes(device_key.as_bytes());
        w.i64(self.expires_at);
        w.bytes(self.nonce.as_bytes());
        out
    }

    pub fn check(&self, expected: SealPurpose, now: i64) -> Result<(), EnvelopeError> {
        if self.purpose != expected {
            return Err(EnvelopeError::WrongPurpose);
        }
        if now >= self.expires_at {
            return Err(EnvelopeError::Expired);
        }
        if self.expires_at - now > self.purpose.max_lifetime_secs() {
            return Err(EnvelopeError::LifetimeTooLong);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct BrokerKeyFingerprint([u8; 32]);

base64url_bytes!(BrokerKeyFingerprint, 32, "keyFingerprint");

impl BrokerKeyFingerprint {
    #[cfg(feature = "sign")]
    pub fn of(broker: Broker, app_key: &SecretText) -> BrokerKeyFingerprint {
        let input = [BROKER_KEY_CONTEXT, &[broker.wire()], app_key.expose().as_bytes()].concat();
        let mut out = [0u8; 32];
        out.copy_from_slice(digest(&SHA256, &input).as_ref());
        BrokerKeyFingerprint(out)
    }

    pub fn owner_hex(&self) -> String {
        self.0.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TokenProof([u8; 32]);

base64url_bytes!(TokenProof, 32, "proof");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VaultReturnKey([u8; HPKE_ENC_BYTES]);

base64url_bytes!(VaultReturnKey, 65, "tokenReturnKey");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BrokerKey {
    pub broker: Broker,
    pub label: String,
    pub app_key: SecretText,
    pub app_secret: SecretText,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hts_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string")]
    pub account_no: Option<crate::gateway::BrokerAccountNo>,
}

impl BrokerKey {
    #[cfg(feature = "sign")]
    pub fn fingerprint(&self) -> BrokerKeyFingerprint {
        BrokerKeyFingerprint::of(self.broker, &self.app_key)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BrokerToken {
    pub broker: Broker,
    #[ts(type = "string")]
    pub key_fingerprint: BrokerKeyFingerprint,
    pub access_token: SecretText,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub approval_key: Option<SecretText>,
    #[ts(type = "number")]
    pub expires_at: i64,
    #[ts(type = "string")]
    pub proof: TokenProof,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyBundleError {
    Empty,
    TooManyKeys,
    BadLabel,
    EmptySecret,
    DuplicateKey,
    TokenWithoutKey,
    BadHtsId,
    BadAccountNo,
}

impl fmt::Display for KeyBundleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            KeyBundleError::Empty => "키가 없다",
            KeyBundleError::TooManyKeys => "키가 너무 많다",
            KeyBundleError::BadLabel => "키 이름은 1~20자다",
            KeyBundleError::EmptySecret => "앱키나 시크릿이 비었다",
            KeyBundleError::DuplicateKey => "같은 앱키가 두 번 있다",
            KeyBundleError::TokenWithoutKey => "토큰의 키가 묶음에 없다",
            KeyBundleError::BadHtsId => "HTS ID는 그 칸이 있는 증권사 키에만, 영숫자 1~16자다",
            KeyBundleError::BadAccountNo => "계좌번호는 그 칸이 있는 증권사 키에만, 숫자 10자리(8-2)다",
        };
        f.write_str(text)
    }
}

impl std::error::Error for KeyBundleError {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct KeyBundle {
    pub keys: Vec<BrokerKey>,
    #[serde(default)]
    pub tokens: Vec<BrokerToken>,
    #[ts(type = "string")]
    pub token_return_key: VaultReturnKey,
}

#[cfg(feature = "sign")]
impl KeyBundle {
    pub fn validate(&self) -> Result<(), KeyBundleError> {
        let seen = validate_keys(&self.keys)?;
        if self.tokens.iter().any(|token| !seen.contains(&token.key_fingerprint)) {
            return Err(KeyBundleError::TokenWithoutKey);
        }
        Ok(())
    }
}

#[cfg(feature = "sign")]
pub fn validate_keys(keys: &[BrokerKey]) -> Result<HashSet<BrokerKeyFingerprint>, KeyBundleError> {
    if keys.is_empty() {
        return Err(KeyBundleError::Empty);
    }
    if keys.len() > MAX_BROKER_KEYS {
        return Err(KeyBundleError::TooManyKeys);
    }
    let mut seen = HashSet::new();
    for key in keys {
        if !(1..=BROKER_KEY_LABEL_MAX_CHARS).contains(&key.label.chars().count()) {
            return Err(KeyBundleError::BadLabel);
        }
        if key.app_key.is_empty() || key.app_secret.is_empty() {
            return Err(KeyBundleError::EmptySecret);
        }
        let profile = key.broker.profile();
        if let Some(hts_id) = &key.hts_id {
            let shaped = (1..=HTS_ID_MAX_CHARS).contains(&hts_id.len()) && hts_id.bytes().all(|b| b.is_ascii_alphanumeric());
            if !profile.takes(KeyField::HtsId) || !shaped {
                return Err(KeyBundleError::BadHtsId);
            }
        }
        if let Some(account) = &key.account_no {
            let digits: String = account.as_str().chars().filter(|c| *c != '-').collect();
            if !profile.takes(KeyField::AccountNo) || digits.len() != 10 || !digits.bytes().all(|b| b.is_ascii_digit()) {
                return Err(KeyBundleError::BadAccountNo);
            }
        }
        if !seen.insert(key.fingerprint()) {
            return Err(KeyBundleError::DuplicateKey);
        }
    }
    Ok(seen)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct TokenReturn {
    pub tokens: Vec<BrokerToken>,
}

#[cfg(test)]
mod owner_hex_tests {
    use super::*;

    #[test]
    fn the_owner_hex_is_the_thirty_two_fingerprint_bytes_in_lowercase_hex() {
        let mut bytes = [0u8; 32];
        bytes[0] = 0x0a;
        bytes[1] = 0xff;
        bytes[31] = 0xb7;
        let hex = BrokerKeyFingerprint::from_bytes(bytes).owner_hex();
        assert_eq!(hex.len(), 64);
        assert!(hex.starts_with("0aff") && hex.ends_with("b7") && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    }
}
