#[cfg(feature = "sign")]
use ring::digest::{SHA256, digest};
#[cfg(feature = "sign")]
use ring::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::wire::base64url_bytes;

pub const DEVICE_SIGNATURE_MAX_AGE_MS: i64 = 30_000;
pub const DEVICE_SIGNATURE_MAX_SKEW_MS: i64 = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DevicePublicKey([u8; 65]);

base64url_bytes!(DevicePublicKey, 65, "devicePublicKey");

impl DevicePublicKey {
    pub fn parse(bytes: &[u8]) -> Option<DevicePublicKey> {
        let point: [u8; 65] = bytes.try_into().ok()?;
        (point[0] == 0x04).then_some(DevicePublicKey(point))
    }

    #[cfg(feature = "sign")]
    pub fn fingerprint(&self) -> DeviceKeyFingerprint {
        let mut out = [0u8; 32];
        out.copy_from_slice(digest(&SHA256, &self.0).as_ref());
        DeviceKeyFingerprint(out)
    }

    #[cfg(feature = "sign")]
    pub fn verify(&self, message: &[u8], signature: &DeviceSignature) -> bool {
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &self.0).verify(message, &signature.0).is_ok()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct DeviceKeyFingerprint([u8; 32]);

base64url_bytes!(DeviceKeyFingerprint, 32, "deviceKey");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceSignature([u8; 64]);

base64url_bytes!(DeviceSignature, 64, "signature");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureAgeError {
    Stale,
    FromFuture,
}

pub fn check_signed_at(signed_at_ms: i64, now_ms: i64) -> Result<(), SignatureAgeError> {
    if signed_at_ms > now_ms.saturating_add(DEVICE_SIGNATURE_MAX_SKEW_MS) {
        Err(SignatureAgeError::FromFuture)
    } else if now_ms.checked_sub(signed_at_ms).is_none_or(|age| age > DEVICE_SIGNATURE_MAX_AGE_MS) {
        Err(SignatureAgeError::Stale)
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct DeviceKeyBinding {
    #[ts(type = "string")]
    pub public_key: DevicePublicKey,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl DeviceKeyBinding {
    pub fn signing_input(public_key: &DevicePublicKey, signed_at_ms: i64) -> String {
        format!("tikk-device-key-v1\n{}\n{signed_at_ms}", public_key.to_base64url())
    }

    #[cfg(feature = "sign")]
    pub fn verified_key(&self) -> Option<DevicePublicKey> {
        let key = DevicePublicKey::parse(self.public_key.as_bytes())?;
        key.verify(DeviceKeyBinding::signing_input(&key, self.signed_at_ms).as_bytes(), &self.signature).then_some(key)
    }
}
