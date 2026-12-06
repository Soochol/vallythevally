use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::device::DeviceSignature;
use crate::ticket::AccountId;
use crate::wire::DecodeError;
use crate::Broker;

pub const KEY_OWNER_BEAT_EVERY_MS: i64 = 30_000;
pub const KEY_OWNER_STALE_AFTER_MS: i64 = 90_000;
const KEY_FINGERPRINT_HEX_LENGTH: usize = 64;
const KEY_HOLDER_HEX_LENGTH: usize = 32;
pub const KEY_FINGERPRINT_AUDIT_PREFIX_LENGTH: usize = 8;

fn lowercase_hex(text: &str, length: usize, field: &'static str) -> Result<String, DecodeError> {
    if text.len() == length && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) { Ok(text.to_owned()) } else { Err(DecodeError::BadText { field }) }
}

macro_rules! lowercase_hex_text {
    ($name:ident, $length:expr, $field:literal) => {
        #[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
        #[serde(try_from = "String", into = "String")]
        #[ts(export, export_to = "contract/", type = "string")]
        pub struct $name(String);

        impl $name {
            pub fn parse(text: &str) -> Result<Self, DecodeError> {
                lowercase_hex(text, $length, $field).map($name)
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = DecodeError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                $name::parse(&value)
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }
    };
}

lowercase_hex_text!(KeyOwnerFingerprint, KEY_FINGERPRINT_HEX_LENGTH, "keyFingerprint");
lowercase_hex_text!(KeyOwnerHolder, KEY_HOLDER_HEX_LENGTH, "holder");

impl KeyOwnerFingerprint {
    pub fn audit_prefix(&self) -> String {
        self.0[..KEY_FINGERPRINT_AUDIT_PREFIX_LENGTH].to_owned()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum KeyOwnerPlace {
    Web,
    App,
    Gateway,
}

impl KeyOwnerPlace {
    pub const fn label(self) -> &'static str {
        match self {
            KeyOwnerPlace::Web => "web",
            KeyOwnerPlace::App => "app",
            KeyOwnerPlace::Gateway => "gateway",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "web" => Some(KeyOwnerPlace::Web),
            "app" => Some(KeyOwnerPlace::App),
            "gateway" => Some(KeyOwnerPlace::Gateway),
            _ => None,
        }
    }

    pub const fn is_user_seat(self) -> bool {
        matches!(self, KeyOwnerPlace::Web | KeyOwnerPlace::App)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct KeyOwnerClaim {
    pub broker: Broker,
    pub key_fingerprint: KeyOwnerFingerprint,
    pub place: KeyOwnerPlace,
    pub holder: KeyOwnerHolder,
    pub takeover: bool,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl KeyOwnerClaim {
    pub fn signing_input(broker: Broker, key_fingerprint: &KeyOwnerFingerprint, place: KeyOwnerPlace, holder: &KeyOwnerHolder, takeover: bool, signed_at_ms: i64) -> String {
        format!("tikk-key-owner-claim-v1\n{}\n{}\n{}\n{}\n{takeover}\n{signed_at_ms}", broker.label(), key_fingerprint.as_str(), place.label(), holder.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum KeyOwnerState {
    Owned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct KeyOwnerClaimed {
    pub state: KeyOwnerState,
    #[ts(type = "number")]
    pub beat_every_ms: i64,
    #[ts(type = "number")]
    pub stale_after_ms: i64,
}

impl KeyOwnerClaimed {
    pub const fn owned() -> Self {
        KeyOwnerClaimed { state: KeyOwnerState::Owned, beat_every_ms: KEY_OWNER_BEAT_EVERY_MS, stale_after_ms: KEY_OWNER_STALE_AFTER_MS }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum KeyOwnerErrorCode {
    KeyInUse,
    TakenOver,
    NotOwner,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct KeyOwnerConflict {
    pub code: KeyOwnerErrorCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub place: Option<KeyOwnerPlace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub since_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct KeyOwnerBeat {
    pub broker: Broker,
    pub key_fingerprint: KeyOwnerFingerprint,
    pub holder: KeyOwnerHolder,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct KeyOwnerBeatReply {
    #[ts(type = "number")]
    pub order_version: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct KeyOwnerView {
    pub broker: Broker,
    pub key_fingerprint: KeyOwnerFingerprint,
    pub place: KeyOwnerPlace,
    #[ts(type = "number")]
    pub since_ms: i64,
    #[ts(type = "number")]
    pub beat_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum KeyOwnerChange {
    Claimed,
    TookOver,
    Released,
    Stale,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatewayKeyOwnerClaim {
    pub account: AccountId,
    pub broker: Broker,
    pub key_fingerprint: KeyOwnerFingerprint,
    pub place: KeyOwnerPlace,
    pub holder: KeyOwnerHolder,
    pub takeover: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatewayKeyOwnerBeat {
    pub account: AccountId,
    pub broker: Broker,
    pub key_fingerprint: KeyOwnerFingerprint,
    pub holder: KeyOwnerHolder,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fingerprint(digit: char) -> String {
        digit.to_string().repeat(KEY_FINGERPRINT_HEX_LENGTH)
    }

    #[test]
    fn a_fingerprint_is_sixty_four_lowercase_hex_characters() {
        assert!(KeyOwnerFingerprint::parse(&fingerprint('0')).is_ok());
        assert!(KeyOwnerFingerprint::parse(&fingerprint('a')).is_ok());
        assert!(KeyOwnerFingerprint::parse(&fingerprint('A')).is_err());
        assert!(KeyOwnerFingerprint::parse(&fingerprint('g')).is_err());
        assert!(KeyOwnerFingerprint::parse(&"0".repeat(63)).is_err());
        assert!(KeyOwnerFingerprint::parse(&"0".repeat(65)).is_err());
    }

    #[test]
    fn a_holder_is_thirty_two_lowercase_hex_characters() {
        assert!(KeyOwnerHolder::parse(&"b".repeat(32)).is_ok());
        assert!(KeyOwnerHolder::parse(&"b".repeat(31)).is_err());
        assert!(KeyOwnerHolder::parse(&"B".repeat(32)).is_err());
    }

    #[test]
    fn the_audit_prefix_is_the_first_eight_characters() {
        let key = KeyOwnerFingerprint::parse(&format!("{}{}", "1234abcd", "0".repeat(56))).unwrap();
        assert_eq!(key.audit_prefix(), "1234abcd");
    }

    #[test]
    fn the_signing_input_covers_every_claim_field() {
        let key = KeyOwnerFingerprint::parse(&fingerprint('0')).unwrap();
        let holder = KeyOwnerHolder::parse(&"b".repeat(32)).unwrap();
        let base = KeyOwnerClaim::signing_input(Broker::Kiwoom, &key, KeyOwnerPlace::Web, &holder, false, 5);
        assert_ne!(base, KeyOwnerClaim::signing_input(Broker::Kis, &key, KeyOwnerPlace::Web, &holder, false, 5));
        assert_ne!(base, KeyOwnerClaim::signing_input(Broker::Kiwoom, &key, KeyOwnerPlace::App, &holder, false, 5));
        assert_ne!(base, KeyOwnerClaim::signing_input(Broker::Kiwoom, &key, KeyOwnerPlace::Web, &holder, true, 5));
        assert_ne!(base, KeyOwnerClaim::signing_input(Broker::Kiwoom, &key, KeyOwnerPlace::Web, &holder, false, 6));
    }
}
