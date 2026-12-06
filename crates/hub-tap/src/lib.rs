use std::fmt;
use std::path::{Path, PathBuf};

pub const FORMAT_FOLDER: &str = "hub-tap-v1";
pub const SOCKET_SUFFIX: &str = ".sock";
pub const FOLDER_MODE: u32 = 0o700;
pub const SOCKET_MODE: u32 = 0o600;
pub const LENGTH_PREFIX_BYTES: usize = 4;
pub const FIXED_BODY_BYTES: usize = 9;
pub const MAX_BATCH_BYTES: usize = 64 * 1024;
pub const MAX_RECORD_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_KEY_NAME_LEN: usize = 64;

pub fn is_valid_key_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= MAX_KEY_NAME_LEN && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub fn socket_path(dir: &Path, key: &str) -> PathBuf {
    dir.join(FORMAT_FOLDER).join(format!("{key}{SOCKET_SUFFIX}"))
}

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    pub recv_ms: i64,
    pub kind: RecordKind,
    pub payload: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormatError(pub String);

impl fmt::Display for FormatError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for FormatError {}

pub fn encode_record(out: &mut Vec<u8>, recv_ms: i64, kind: RecordKind, payload: &[u8]) {
    let body_len = u32::try_from(FIXED_BODY_BYTES + payload.len()).expect("레코드 본문은 4GiB보다 작다");
    out.reserve(LENGTH_PREFIX_BYTES + FIXED_BODY_BYTES + payload.len());
    out.extend_from_slice(&body_len.to_le_bytes());
    out.extend_from_slice(&recv_ms.to_le_bytes());
    out.push(kind as u8);
    out.extend_from_slice(payload);
}

fn decode_body(body: &[u8]) -> Result<Record, FormatError> {
    let (recv_ms, kind_and_payload) = body.split_first_chunk::<8>().ok_or_else(|| FormatError("recv_ms 칸이 잘렸습니다".to_owned()))?;
    let kind = RecordKind::from_code(kind_and_payload[0]).ok_or_else(|| FormatError(format!("모르는 종류 {}", kind_and_payload[0])))?;
    Ok(Record { recv_ms: i64::from_le_bytes(*recv_ms), kind, payload: kind_and_payload[1..].to_vec() })
}

pub fn decode_records(bytes: &[u8]) -> Result<Vec<Record>, FormatError> {
    let mut records = Vec::new();
    let mut rest = bytes;
    while !rest.is_empty() {
        let (length, after_length) = rest.split_first_chunk::<LENGTH_PREFIX_BYTES>().ok_or_else(|| FormatError("길이 칸이 잘렸습니다".to_owned()))?;
        let body_len = u32::from_le_bytes(*length) as usize;
        if !(FIXED_BODY_BYTES..=MAX_RECORD_BYTES).contains(&body_len) || after_length.len() < body_len {
            return Err(FormatError(format!("본문 길이 {body_len}가 맞지 않습니다")));
        }
        let (body, after_body) = after_length.split_at(body_len);
        records.push(decode_body(body)?);
        rest = after_body;
    }
    Ok(records)
}

#[derive(Debug, Default)]
pub struct Decoder {
    buffer: Vec<u8>,
}

impl Decoder {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Record>, FormatError> {
        self.buffer.extend_from_slice(bytes);
        let mut records = Vec::new();
        let mut consumed = 0;
        loop {
            let rest = &self.buffer[consumed..];
            let Some((length, after_length)) = rest.split_first_chunk::<LENGTH_PREFIX_BYTES>() else { break };
            let body_len = u32::from_le_bytes(*length) as usize;
            if !(FIXED_BODY_BYTES..=MAX_RECORD_BYTES).contains(&body_len) {
                return Err(FormatError(format!("본문 길이 {body_len}가 맞지 않습니다")));
            }
            if after_length.len() < body_len {
                break;
            }
            records.push(decode_body(&after_length[..body_len])?);
            consumed += LENGTH_PREFIX_BYTES + body_len;
        }
        self.buffer.drain(..consumed);
        Ok(records)
    }

    pub fn clear(&mut self) {
        self.buffer.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_round_trip_through_batch_and_streaming_decoders() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, 1_795_359_600_123, RecordKind::Frame, "{\"trnm\":\"REAL\",\"종목\":1}".as_bytes());
        encode_record(&mut bytes, -5, RecordKind::LinkDown, b"");
        encode_record(&mut bytes, 7, RecordKind::LinkUp, b"");

        let batch = decode_records(&bytes).unwrap();
        assert_eq!(batch.len(), 3);
        assert_eq!(batch[0], Record { recv_ms: 1_795_359_600_123, kind: RecordKind::Frame, payload: "{\"trnm\":\"REAL\",\"종목\":1}".as_bytes().to_vec() });
        assert_eq!(batch[1], Record { recv_ms: -5, kind: RecordKind::LinkDown, payload: Vec::new() });
        assert_eq!(batch[2], Record { recv_ms: 7, kind: RecordKind::LinkUp, payload: Vec::new() });

        let mut decoder = Decoder::default();
        let mut streamed = Vec::new();
        for chunk in bytes.chunks(5) {
            streamed.extend(decoder.push(chunk).unwrap());
        }
        assert_eq!(streamed, batch);
    }

    #[test]
    fn the_first_record_bytes_match_the_documented_layout() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, 0x0102_0304_0506_0708, RecordKind::LinkUp, b"ab");
        assert_eq!(bytes, [11, 0, 0, 0, 8, 7, 6, 5, 4, 3, 2, 1, 1, b'a', b'b']);
    }

    #[test]
    fn truncated_oversized_undersized_or_unknown_records_are_refused() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, 1, RecordKind::Frame, b"x");
        assert!(decode_records(&bytes[..bytes.len() - 1]).is_err());
        assert!(decode_records(&bytes[..3]).is_err());
        bytes[12] = 9;
        assert!(decode_records(&bytes).is_err());
        assert!(Decoder::default().push(&bytes).is_err());
        assert!(Decoder::default().push(&5u32.to_le_bytes()).is_err());
        assert!(Decoder::default().push(&((MAX_RECORD_BYTES as u32) + 1).to_le_bytes()).is_err());
    }

    #[test]
    fn key_names_up_to_sixty_four_bytes_are_accepted_and_longer_or_unsafe_ones_are_rejected() {
        let max_name = "k".repeat(MAX_KEY_NAME_LEN);
        let over_name = "k".repeat(MAX_KEY_NAME_LEN + 1);
        assert_eq!(MAX_KEY_NAME_LEN, 64);
        assert!(is_valid_key_name("live-1_A"));
        assert!(is_valid_key_name(&max_name));
        assert!(!is_valid_key_name(&over_name));
        assert!(!is_valid_key_name(""));
        assert!(!is_valid_key_name("../x"));
        assert!(!is_valid_key_name("a/b"));
        assert_eq!(socket_path(Path::new("/run/hub"), &max_name), PathBuf::from(format!("/run/hub/hub-tap-v1/{max_name}.sock")));
    }
}
