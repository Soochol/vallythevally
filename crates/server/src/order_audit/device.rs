use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use contract::device::{DeviceKeyBinding, DevicePublicKey, DeviceSignature, DeviceSigner};

use crate::kiwoom::private_file::{FileError, PrivateFile};

pub struct DeviceKey(DeviceSigner);

impl DeviceKey {
    pub fn generate() -> (DeviceKey, Vec<u8>) {
        let (signer, pkcs8) = DeviceSigner::generate();
        (DeviceKey(signer), pkcs8)
    }

    pub fn load_or_create(file: &PrivateFile) -> Result<DeviceKey, FileError> {
        if let Some(text) = file.read()? {
            let bytes = STANDARD.decode(text.trim()).map_err(|_| file.error("기기 키 파일을 읽을 수 없습니다"))?;
            return DeviceSigner::from_pkcs8(&bytes).map(DeviceKey).ok_or_else(|| file.error("기기 키 파일이 올바른 키가 아닙니다"));
        }
        let (key, bytes) = DeviceKey::generate();
        file.write(STANDARD.encode(bytes).as_bytes())?;
        Ok(key)
    }

    pub fn public_key(&self) -> DevicePublicKey {
        self.0.public_key()
    }

    pub fn sign(&self, text: &str) -> DeviceSignature {
        self.0.sign(text)
    }

    pub fn binding(&self, signed_at_ms: i64) -> DeviceKeyBinding {
        let public_key = self.public_key();
        let signature = self.sign(&DeviceKeyBinding::signing_input(&public_key, signed_at_ms));
        DeviceKeyBinding { public_key, signed_at_ms, signature }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_created_once_and_signatures_verify_against_its_public_key() {
        let dir = tempfile::tempdir().unwrap();
        let file = PrivateFile::new(dir.path().join("private").join("device-key"));
        let first = DeviceKey::load_or_create(&file).unwrap();
        let again = DeviceKey::load_or_create(&file).unwrap();
        assert_eq!(first.public_key(), again.public_key(), "같은 파일은 같은 키다");
        let signature = first.sign("tikk-order-v1\nexample");
        assert!(again.public_key().verify(b"tikk-order-v1\nexample", &signature));
        assert!(!again.public_key().verify(b"tikk-order-v1\nother", &signature));
        let binding = first.binding(1_700_000_000_000);
        assert!(binding.verified_key().is_some_and(|key| key == first.public_key()));
    }

    #[test]
    fn an_unreadable_key_file_is_an_error_not_a_new_key() {
        let dir = tempfile::tempdir().unwrap();
        let file = PrivateFile::new(dir.path().join("private").join("device-key"));
        file.write(b"not a key").unwrap();
        assert!(DeviceKey::load_or_create(&file).is_err());
        assert_eq!(file.read().unwrap().as_deref(), Some("not a key"), "망가진 파일을 덮어쓰지 않는다");
    }
}
