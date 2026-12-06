use std::path::{Path, PathBuf};

use crate::protocol::KeyName;

pub const FORMAT_FOLDER: &str = "hub-tap-v1";
pub const SOCKET_SUFFIX: &str = ".sock";
pub const FOLDER_MODE: u32 = 0o700;
pub const SOCKET_MODE: u32 = 0o600;
pub const LENGTH_PREFIX_BYTES: usize = 4;
pub const FIXED_BODY_BYTES: usize = 9;
pub const MAX_BATCH_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum RecordKind {
    Frame = 0,
    LinkUp = 1,
    LinkDown = 2,
}

impl RecordKind {
    pub fn from_code(code: u8) -> Option<RecordKind> {
        match code {
            0 => Some(RecordKind::Frame),
            1 => Some(RecordKind::LinkUp),
            2 => Some(RecordKind::LinkDown),
            _ => None,
        }
    }
}

pub fn socket_path(hub_tap_dir: &Path, key: &KeyName) -> PathBuf {
    hub_tap_dir.join(FORMAT_FOLDER).join(format!("{key}{SOCKET_SUFFIX}"))
}

pub fn encode_record(out: &mut Vec<u8>, recv_ms: i64, kind: RecordKind, payload: &[u8]) {
    let body_len = u32::try_from(FIXED_BODY_BYTES + payload.len()).expect("레코드 본문은 4GiB보다 작다");
    out.reserve(LENGTH_PREFIX_BYTES + FIXED_BODY_BYTES + payload.len());
    out.extend_from_slice(&body_len.to_le_bytes());
    out.extend_from_slice(&recv_ms.to_le_bytes());
    out.push(kind as u8);
    out.extend_from_slice(payload);
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedRecord {
    pub recv_ms: i64,
    pub kind: RecordKind,
    pub payload: Vec<u8>,
}

pub fn decode_records(bytes: &[u8]) -> Result<Vec<DecodedRecord>, String> {
    let mut records = Vec::new();
    let mut rest = bytes;
    while !rest.is_empty() {
        let (length, after_length) = rest.split_first_chunk::<LENGTH_PREFIX_BYTES>().ok_or("길이 칸이 잘렸습니다")?;
        let body_len = u32::from_le_bytes(*length) as usize;
        if body_len < FIXED_BODY_BYTES || after_length.len() < body_len {
            return Err(format!("본문 길이 {body_len}가 맞지 않습니다"));
        }
        let (body, after_body) = after_length.split_at(body_len);
        let (recv_ms, kind_and_payload) = body.split_first_chunk::<8>().ok_or("recv_ms 칸이 잘렸습니다")?;
        let kind = RecordKind::from_code(kind_and_payload[0]).ok_or_else(|| format!("모르는 종류 {}", kind_and_payload[0]))?;
        records.push(DecodedRecord { recv_ms: i64::from_le_bytes(*recv_ms), kind, payload: kind_and_payload[1..].to_vec() });
        rest = after_body;
    }
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_round_trip_through_the_byte_table() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, 1_795_359_600_123, RecordKind::Frame, "{\"trnm\":\"REAL\",\"종목\":1}".as_bytes());
        encode_record(&mut bytes, -5, RecordKind::LinkDown, b"");
        encode_record(&mut bytes, 7, RecordKind::LinkUp, b"");
        let records = decode_records(&bytes).unwrap();
        assert_eq!(records.len(), 3);
        assert_eq!(records[0], DecodedRecord { recv_ms: 1_795_359_600_123, kind: RecordKind::Frame, payload: "{\"trnm\":\"REAL\",\"종목\":1}".as_bytes().to_vec() });
        assert_eq!(records[1], DecodedRecord { recv_ms: -5, kind: RecordKind::LinkDown, payload: Vec::new() });
        assert_eq!(records[2].kind, RecordKind::LinkUp);
    }

    #[test]
    fn the_first_record_bytes_match_the_documented_layout() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, 0x0102_0304_0506_0708, RecordKind::LinkUp, b"ab");
        assert_eq!(bytes, [11, 0, 0, 0, 8, 7, 6, 5, 4, 3, 2, 1, 1, b'a', b'b']);
    }

    #[test]
    fn truncated_or_unknown_records_are_refused() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, 1, RecordKind::Frame, b"x");
        assert!(decode_records(&bytes[..bytes.len() - 1]).is_err());
        assert!(decode_records(&bytes[..3]).is_err());
        bytes[12] = 9;
        assert!(decode_records(&bytes).is_err());
    }

    #[test]
    fn the_socket_lives_under_the_versioned_folder() {
        let key = KeyName::parse("collect-01").unwrap();
        assert_eq!(socket_path(Path::new("/run/hub"), &key), PathBuf::from("/run/hub/hub-tap-v1/collect-01.sock"));
    }
}
