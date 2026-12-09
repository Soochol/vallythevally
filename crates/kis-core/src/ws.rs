use std::fmt;

use aes::Aes256;
use base64::Engine;
use cbc::cipher::block_padding::Pkcs7;
use cbc::cipher::{BlockDecryptMut, KeyIvInit};
use contract::gateway::BrokerAccountRef;
use domain::Venue;
use serde::Deserialize;
use serde_json::json;

use crate::error::{Failure, judge_control};
use crate::secret::{AccountNumber, SecretString};
use crate::wire::{KIS_CUSTOMER_TYPE, KIS_FILL_NOTICE_TR, kis_account_matches};

pub const PINGPONG: &str = "PINGPONG";
const REGISTER: &str = "1";
const UNREGISTER: &str = "2";
const KEY_BYTES: usize = 32;
const IV_BYTES: usize = 16;
const ACCOUNT_COLUMN: usize = 1;
const ORDER_COLUMN: usize = 2;
const QUANTITY_COLUMN: usize = 9;
const FILLED_COLUMN: usize = 13;
const EXCHANGE_COLUMN: usize = 19;
const FILLED: &str = "2";

#[derive(Clone, PartialEq, Eq)]
pub struct NoticeCipher {
    key: SecretString,
    iv: SecretString,
}

impl NoticeCipher {
    pub fn new(key: String, iv: String) -> Option<NoticeCipher> {
        (key.len() == KEY_BYTES && iv.len() == IV_BYTES).then(|| NoticeCipher { key: SecretString::new(key), iv: SecretString::new(iv) })
    }

    pub fn open(&self, sealed: &str) -> Option<String> {
        let bytes = base64::engine::general_purpose::STANDARD.decode(sealed.trim()).ok()?;
        let decryptor = cbc::Decryptor::<Aes256>::new_from_slices(self.key.expose().as_bytes(), self.iv.expose().as_bytes()).ok()?;
        String::from_utf8(decryptor.decrypt_padded_vec_mut::<Pkcs7>(&bytes).ok()?).ok()
    }
}

impl fmt::Debug for NoticeCipher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("NoticeCipher([가림])")
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct FillNotice {
    account: AccountNumber,
    pub order_no: String,
    pub filled: bool,
    pub quantity: Option<u64>,
    pub venue: Option<Venue>,
}

impl FillNotice {
    pub fn matches_account(&self, target: &BrokerAccountRef) -> bool {
        kis_account_matches(self.account.expose(), target)
    }

    pub fn account(&self) -> &AccountNumber {
        &self.account
    }
}

impl fmt::Debug for FillNotice {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FillNotice")
            .field("order_no", &self.order_no)
            .field("filled", &self.filled)
            .field("quantity", &self.quantity)
            .field("venue", &self.venue)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KisWsFrame {
    Ping,
    Registered { tr_id: String, tr_key: String, cipher: Option<NoticeCipher> },
    Rejected { tr_id: Option<String>, failure: Failure },
    Notices(Vec<FillNotice>),
    Undecryptable,
    Other,
}

fn control_message(approval_key: &str, tr_type: &str, hts_id: &str) -> SecretString {
    SecretString::new(
        json!({
            "header": { "approval_key": approval_key, "custtype": KIS_CUSTOMER_TYPE, "tr_type": tr_type, "content-type": "utf-8" },
            "body": { "input": { "tr_id": KIS_FILL_NOTICE_TR, "tr_key": hts_id } },
        })
        .to_string(),
    )
}

pub fn fill_notice_subscribe_message(approval_key: &str, hts_id: &str) -> SecretString {
    control_message(approval_key, REGISTER, hts_id)
}

pub fn fill_notice_unsubscribe_message(approval_key: &str, hts_id: &str) -> SecretString {
    control_message(approval_key, UNREGISTER, hts_id)
}

fn exchange_venue(code: &str) -> Option<Venue> {
    match code.trim() {
        "1" | "3" => Some(Venue::Krx),
        "2" | "4" => Some(Venue::Nxt),
        _ => None,
    }
}

pub fn read_notices(plain: &str, count: u32) -> Vec<FillNotice> {
    let fields: Vec<&str> = plain.split('^').collect();
    let count = count.max(1) as usize;
    if fields.len() < count || !fields.len().is_multiple_of(count) {
        return Vec::new();
    }
    fields
        .chunks(fields.len() / count)
        .filter_map(|record| {
            let text = |index: usize| record.get(index).map(|field| field.trim()).filter(|field| !field.is_empty());
            let filled = text(FILLED_COLUMN) == Some(FILLED);
            let quantity = filled.then(|| text(QUANTITY_COLUMN).and_then(|value| value.parse::<u64>().ok()).filter(|&qty| qty > 0)).flatten();
            Some(FillNotice {
                account: AccountNumber::new(text(ACCOUNT_COLUMN)?.to_owned()),
                order_no: text(ORDER_COLUMN)?.to_owned(),
                filled,
                quantity,
                venue: text(EXCHANGE_COLUMN).and_then(exchange_venue),
            })
        })
        .collect()
}

#[derive(Deserialize, Default)]
struct ControlEnvelope {
    #[serde(default)]
    header: ControlHeader,
    #[serde(default)]
    body: Option<ControlBody>,
}

#[derive(Deserialize, Default)]
struct ControlHeader {
    #[serde(default)]
    tr_id: Option<String>,
    #[serde(default)]
    tr_key: Option<String>,
}

#[derive(Deserialize)]
struct ControlBody {
    #[serde(default)]
    rt_cd: String,
    #[serde(default)]
    msg_cd: String,
    #[serde(default)]
    output: Option<ControlOutput>,
}

#[derive(Deserialize)]
struct ControlOutput {
    #[serde(default)]
    key: String,
    #[serde(default)]
    iv: String,
}

pub fn parse_ws_frame(text: &str, cipher: Option<&NoticeCipher>) -> KisWsFrame {
    if text.starts_with('{') {
        let Ok(control) = serde_json::from_str::<ControlEnvelope>(text) else { return KisWsFrame::Other };
        if control.header.tr_id.as_deref() == Some(PINGPONG) {
            return KisWsFrame::Ping;
        }
        let Some(body) = control.body else { return KisWsFrame::Other };
        if let Some(failure) = judge_control(&body.rt_cd, &body.msg_cd) {
            return KisWsFrame::Rejected { tr_id: control.header.tr_id, failure };
        }
        let cipher = body.output.and_then(|output| NoticeCipher::new(output.key, output.iv));
        return match (control.header.tr_id, control.header.tr_key) {
            (Some(tr_id), Some(tr_key)) => KisWsFrame::Registered { tr_id, tr_key, cipher },
            _ => KisWsFrame::Other,
        };
    }
    let mut parts = text.splitn(4, '|');
    let (Some(flag), Some(tr_id), Some(count_text), Some(payload)) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return KisWsFrame::Other;
    };
    if tr_id != KIS_FILL_NOTICE_TR {
        return KisWsFrame::Other;
    }
    let Ok(count) = count_text.parse::<u32>() else { return KisWsFrame::Other };
    match flag {
        "1" => match cipher.and_then(|cipher| cipher.open(payload)) {
            Some(plain) => KisWsFrame::Notices(read_notices(&plain, count)),
            None => KisWsFrame::Undecryptable,
        },
        "0" => KisWsFrame::Notices(read_notices(payload, count)),
        _ => KisWsFrame::Other,
    }
}

#[cfg(test)]
mod tests {
    use cbc::cipher::BlockEncryptMut;
    use contract::Broker;
    use contract::gateway::BrokerAccountNo;

    use super::*;
    use crate::error::Category;

    fn seal(key: &str, iv: &str, plain: &str) -> String {
        base64::engine::general_purpose::STANDARD.encode(cbc::Encryptor::<Aes256>::new_from_slices(key.as_bytes(), iv.as_bytes()).unwrap().encrypt_padded_vec_mut::<Pkcs7>(plain.as_bytes()))
    }

    #[test]
    fn subscribe_and_unsubscribe_carry_approval_and_hts_id_and_redact_debug() {
        let sub = fill_notice_subscribe_message("APPR-99", "fakeuser");
        assert!(!format!("{sub:?} {sub}").contains("APPR-99"));
        let value: serde_json::Value = serde_json::from_str(sub.expose()).unwrap();
        assert_eq!(value["header"], json!({"approval_key": "APPR-99", "custtype": "P", "tr_type": "1", "content-type": "utf-8"}));
        assert_eq!(value["body"]["input"], json!({"tr_id": "H0STCNI0", "tr_key": "fakeuser"}));
        let unsub = fill_notice_unsubscribe_message("APPR-99", "fakeuser");
        assert_eq!(serde_json::from_str::<serde_json::Value>(unsub.expose()).unwrap()["header"]["tr_type"], "2");
    }

    #[test]
    fn ping_registered_and_rejected_control_frames_parse_cleanly() {
        assert_eq!(parse_ws_frame(r#"{"header":{"tr_id":"PINGPONG","datetime":"20261207090000"}}"#, None), KisWsFrame::Ping);
        let reg = r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"0","msg_cd":"OPSP0000","output":{"key":"FAKE-NOTICE-KEY-0123456789abcdef","iv":"FAKE-NOTICE-IV-0"}}}"#;
        let KisWsFrame::Registered { tr_id, tr_key, cipher } = parse_ws_frame(reg, None) else { panic!("expected registered") };
        assert_eq!((tr_id.as_str(), tr_key.as_str()), ("H0STCNI0", "fakeuser"));
        let cipher = cipher.expect("valid cipher");
        assert!(!format!("{cipher:?}").contains("FAKE"));

        let rej = r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"9","msg_cd":"OPSP8996"}}"#;
        let KisWsFrame::Rejected { tr_id, failure } = parse_ws_frame(rej, None) else { panic!("expected rejected") };
        assert_eq!((tr_id.as_deref(), failure.category()), (Some("H0STCNI0"), Category::InUseElsewhere));
    }

    #[test]
    fn sealed_and_plain_fill_notices_decrypt_match_account_and_hide_account_in_debug() {
        let (key, iv) = ("FAKE-NOTICE-KEY-0123456789abcdef", "FAKE-NOTICE-IV-0");
        let plain = "fakeuser^5001235601^0000117057^^02^0^00^0^005930^3^71000^093001^0^2^2^91252^1^합성^0^4^Y^^^^^71000";
        let frame = format!("1|H0STCNI0|001|{}", seal(key, iv, plain));
        assert_eq!(parse_ws_frame(&frame, None), KisWsFrame::Undecryptable);
        let cipher = NoticeCipher::new(key.into(), iv.into()).unwrap();
        let KisWsFrame::Notices(notices) = parse_ws_frame(&frame, Some(&cipher)) else { panic!("expected notices") };
        assert_eq!(notices.len(), 1);
        let target = BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse("5001235601").unwrap() };
        assert!(notices[0].matches_account(&target));
        assert_eq!((notices[0].order_no.as_str(), notices[0].filled, notices[0].quantity, notices[0].venue), ("0000117057", true, Some(3), Some(Venue::Nxt)));
        assert!(!format!("{:?}", notices[0]).contains("50012356"));

        let plain_frame = format!("0|H0STCNI0|001|{plain}");
        assert_eq!(parse_ws_frame(&plain_frame, None), KisWsFrame::Notices(notices));

        let wrong = NoticeCipher::new("FAKE-NOTICE-KEY-ffffffffffffffff".into(), iv.into()).unwrap();
        assert_eq!(parse_ws_frame(&frame, Some(&wrong)), KisWsFrame::Undecryptable);
    }
}
