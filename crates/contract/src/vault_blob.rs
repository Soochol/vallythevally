use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::device::DeviceSignature;
use crate::wire::decode_base64url;

pub const VAULT_BLOB_FORMAT: u8 = 1;
pub const MAX_VAULT_BLOB_BODY_BYTES: usize = 16 * 1024;
pub const MAX_VAULT_CIPHERTEXT_CHARS: usize = 12 * 1024;
pub const VAULT_SALT_BYTES: usize = 16;
pub const VAULT_IV_BYTES: usize = 12;
pub const ARGON2ID_MIN_MEMORY_KIB: u32 = 64 * 1024;
pub const ARGON2ID_MIN_ITERATIONS: u32 = 3;
pub const PBKDF2_MIN_ITERATIONS: u32 = 600_000;
pub const VAULT_BLOB_READS_PER_HOUR: usize = 20;
pub const VAULT_BLOB_SIGNED_AT_HEADER: &str = "x-tikk-signed-at";
pub const VAULT_BLOB_SIGNATURE_HEADER: &str = "x-tikk-signature";
const SIGNING_CONTEXT: &str = "tikk-vault-blob-v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum VaultKdf {
    Argon2id { memory_kib: u32, iterations: u32, parallelism: u32 },
    Pbkdf2Sha256 { iterations: u32 },
}

impl VaultKdf {
    pub fn meets_floor(&self) -> bool {
        match *self {
            VaultKdf::Argon2id { memory_kib, iterations, parallelism } => memory_kib >= ARGON2ID_MIN_MEMORY_KIB && iterations >= ARGON2ID_MIN_ITERATIONS && parallelism >= 1,
            VaultKdf::Pbkdf2Sha256 { iterations } => iterations >= PBKDF2_MIN_ITERATIONS,
        }
    }

    pub fn text(&self) -> String {
        match *self {
            VaultKdf::Argon2id { memory_kib, iterations, parallelism } => format!("argon2id:m={memory_kib},t={iterations},p={parallelism}"),
            VaultKdf::Pbkdf2Sha256 { iterations } => format!("pbkdf2-sha256:i={iterations}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct VaultBlob {
    pub format: u8,
    #[ts(type = "number")]
    pub version: u64,
    pub kdf: VaultKdf,
    pub salt: String,
    pub iv: String,
    pub ciphertext: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultBlobError {
    Format,
    WeakKdf,
    Salt,
    Iv,
    Ciphertext,
    Version,
}

impl VaultBlobError {
    pub fn message(self) -> &'static str {
        match self {
            VaultBlobError::Format => "금고 묶음 형식이 맞지 않습니다",
            VaultBlobError::WeakKdf => "키 유도 설정이 하한보다 낮습니다",
            VaultBlobError::Salt => "salt는 16바이트 base64url이어야 합니다",
            VaultBlobError::Iv => "iv는 12바이트 base64url이어야 합니다",
            VaultBlobError::Ciphertext => "암호문이 비었거나 너무 깁니다",
            VaultBlobError::Version => "판 번호는 읽은 판 번호보다 1 커야 합니다",
        }
    }
}

impl VaultBlob {
    pub fn check(&self, read_version: u64) -> Result<(), VaultBlobError> {
        let bytes = |text: &str, field| decode_base64url(text, field).map(|bytes| bytes.len());
        if self.format != VAULT_BLOB_FORMAT {
            return Err(VaultBlobError::Format);
        }
        if !self.kdf.meets_floor() {
            return Err(VaultBlobError::WeakKdf);
        }
        if bytes(&self.salt, "salt") != Ok(VAULT_SALT_BYTES) {
            return Err(VaultBlobError::Salt);
        }
        if bytes(&self.iv, "iv") != Ok(VAULT_IV_BYTES) {
            return Err(VaultBlobError::Iv);
        }
        if self.ciphertext.is_empty() || self.ciphertext.len() > MAX_VAULT_CIPHERTEXT_CHARS || decode_base64url(&self.ciphertext, "ciphertext").is_err() {
            return Err(VaultBlobError::Ciphertext);
        }
        if Some(self.version) != read_version.checked_add(1) {
            return Err(VaultBlobError::Version);
        }
        Ok(())
    }

    #[cfg(feature = "sign")]
    fn ciphertext_digest(&self) -> String {
        crate::wire::encode_base64url(ring::digest::digest(&ring::digest::SHA256, self.ciphertext.as_bytes()).as_ref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct VaultBlobView {
    pub blob: VaultBlob,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct VaultBlobConflict {
    pub code: String,
    #[ts(type = "number | null")]
    pub latest_version: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct VaultBlobPut {
    #[ts(type = "number")]
    pub read_version: u64,
    pub blob: VaultBlob,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl VaultBlobPut {
    #[cfg(feature = "sign")]
    pub fn signing_input(read_version: u64, blob: &VaultBlob, signed_at_ms: i64) -> String {
        format!("{SIGNING_CONTEXT}\nput\n{read_version}\n{}\n{}\n{}\n{}\n{}\n{}\n{signed_at_ms}", blob.version, blob.format, blob.kdf.text(), blob.salt, blob.iv, blob.ciphertext_digest())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct VaultBlobDelete {
    #[ts(type = "number")]
    pub read_version: u64,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl VaultBlobDelete {
    pub fn signing_input(read_version: u64, signed_at_ms: i64) -> String {
        format!("{SIGNING_CONTEXT}\ndelete\n{read_version}\n{signed_at_ms}")
    }
}

pub fn vault_blob_read_signing_input(signed_at_ms: i64) -> String {
    format!("{SIGNING_CONTEXT}\nget\n{signed_at_ms}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_put_signing_input_matches_the_web_vector() {
        let blob = VaultBlob { format: 1, version: 2, kdf: VaultKdf::Pbkdf2Sha256 { iterations: 600_000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA".into(), iv: "AAAAAAAAAAAAAAAA".into(), ciphertext: "eA".into() };
        assert_eq!(VaultBlobPut::signing_input(1, &blob, 7), "tikk-vault-blob-v1\nput\n1\n2\n1\npbkdf2-sha256:i=600000\nAAAAAAAAAAAAAAAAAAAAAA\nAAAAAAAAAAAAAAAA\ntu14E33USzgoR6LsqWvoz6XG1eoW2hCHXGU81diGeOE\n7");
        assert_eq!(VaultBlobDelete::signing_input(3, 9), "tikk-vault-blob-v1\ndelete\n3\n9");
        assert_eq!(vault_blob_read_signing_input(5), "tikk-vault-blob-v1\nget\n5");
    }
}
