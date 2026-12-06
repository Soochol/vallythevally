use std::path::{Path, PathBuf};

pub use hub_tap::{
    FIXED_BODY_BYTES, FOLDER_MODE, FORMAT_FOLDER, FormatError, LENGTH_PREFIX_BYTES, MAX_BATCH_BYTES, MAX_KEY_NAME_LEN, MAX_RECORD_BYTES,
    Record as DecodedRecord, RecordKind, SOCKET_MODE, SOCKET_SUFFIX, decode_records, encode_record,
};

use crate::protocol::KeyName;

pub fn socket_path(hub_tap_dir: &Path, key: &KeyName) -> PathBuf {
    hub_tap::socket_path(hub_tap_dir, key.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_socket_lives_under_the_versioned_folder() {
        let key = KeyName::parse("collect-01").unwrap();
        assert_eq!(socket_path(Path::new("/run/hub"), &key), PathBuf::from("/run/hub/hub-tap-v1/collect-01.sock"));
    }

    #[test]
    fn a_sixty_four_byte_key_name_uses_the_shared_limit() {
        let long = "a".repeat(MAX_KEY_NAME_LEN);
        let key = KeyName::parse(&long).unwrap();
        assert_eq!(socket_path(Path::new("/run/hub"), &key), PathBuf::from(format!("/run/hub/hub-tap-v1/{long}.sock")));
    }
}
