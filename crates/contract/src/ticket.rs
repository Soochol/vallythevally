use std::fmt;
#[cfg(feature = "sign")]
use std::net::IpAddr;

#[cfg(feature = "sign")]
use ring::hmac;
#[cfg(feature = "sign")]
use ring::signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::device::{DeviceKeyFingerprint, DeviceSignature};
use crate::secret::SecretText;
use crate::wire::{DecodeError, Reader, Writer, base64url_bytes};
#[cfg(feature = "sign")]
use crate::wire::{decode_base64url, encode_base64url};

pub const TICKET_VERSION: u8 = 1;
pub const VISITOR_TICKET_VERSION: u8 = 2;
pub const TICKET_LIFETIME_SECS: i64 = 60;
pub const TICKET_MAX_SKEW_SECS: i64 = 5;
pub const TICKET_CLAIMS_BYTES: usize = 85;
pub const VISITOR_TICKET_CLAIMS_BYTES: usize = 53;
pub const TICKET_TEXT_MAX_BYTES: usize = 256;
#[cfg(feature = "sign")]
const TICKET_SIGNING_CONTEXT: &[u8] = b"tikk-ticket-v1\0";
#[cfg(feature = "sign")]
const VISITOR_ADDRESS_CONTEXT: &[u8] = b"tikk-visitor-address-v1\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct AccountId([u8; 16]);

base64url_bytes!(AccountId, 16, "account");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct VisitorAddress([u8; 16]);

base64url_bytes!(VisitorAddress, 16, "visitor");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TicketHolder {
    Account { account: AccountId, device_key: DeviceKeyFingerprint },
    Visitor(VisitorAddress),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TicketId([u8; 16]);

base64url_bytes!(TicketId, 16, "ticketId");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum Audience {
    Rt,
}

impl Audience {
    pub const fn wire(self) -> u8 {
        match self {
            Audience::Rt => 1,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Audience::Rt => "rt",
        }
    }

    fn from_wire(value: u8) -> Result<Self, DecodeError> {
        match value {
            1 => Ok(Audience::Rt),
            _ => Err(DecodeError::UnknownTag { field: "audience", value }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TicketTarget {
    Rt,
}

impl TicketTarget {
    pub const fn audience(self) -> Audience {
        match self {
            TicketTarget::Rt => Audience::Rt,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TicketError {
    Malformed(DecodeError),
    BadSignature,
    WrongAudience,
    Expired,
    NotYetValid,
    LifetimeTooLong,
}

impl fmt::Display for TicketError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TicketError::Malformed(error) => write!(f, "입장권 형식이 틀렸다: {error}"),
            TicketError::BadSignature => f.write_str("입장권 서명이 맞지 않는다"),
            TicketError::WrongAudience => f.write_str("입장권 대상이 다르다"),
            TicketError::Expired => f.write_str("입장권이 만료됐다"),
            TicketError::NotYetValid => f.write_str("입장권 발급 시각이 미래다"),
            TicketError::LifetimeTooLong => f.write_str("입장권 수명이 60초를 넘는다"),
        }
    }
}

impl std::error::Error for TicketError {}

impl From<DecodeError> for TicketError {
    fn from(error: DecodeError) -> Self {
        TicketError::Malformed(error)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TicketClaims {
    audience: Audience,
    holder: TicketHolder,
    ticket_id: TicketId,
    issued_at: i64,
    expires_at: i64,
}

impl TicketClaims {
    pub fn new(audience: Audience, holder: TicketHolder, ticket_id: TicketId, issued_at: i64) -> Result<Self, TicketError> {
        let expires_at = issued_at.checked_add(TICKET_LIFETIME_SECS).ok_or(TicketError::LifetimeTooLong)?;
        let claims = TicketClaims { audience, holder, ticket_id, issued_at, expires_at };
        claims.check_shape()?;
        Ok(claims)
    }

    pub const fn audience(&self) -> Audience {
        self.audience
    }

    pub const fn holder(&self) -> TicketHolder {
        self.holder
    }

    pub const fn ticket_id(&self) -> TicketId {
        self.ticket_id
    }

    pub const fn issued_at(&self) -> i64 {
        self.issued_at
    }

    pub const fn expires_at(&self) -> i64 {
        self.expires_at
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(TICKET_CLAIMS_BYTES);
        let mut w = Writer(&mut out);
        w.u8(match self.holder {
            TicketHolder::Account { .. } => TICKET_VERSION,
            TicketHolder::Visitor(_) => VISITOR_TICKET_VERSION,
        });
        w.u8(self.audience.wire());
        w.u8(0);
        w.u16(0);
        match self.holder {
            TicketHolder::Account { account, device_key } => {
                w.bytes(account.as_bytes());
                w.bytes(device_key.as_bytes());
            }
            TicketHolder::Visitor(address) => w.bytes(address.as_bytes()),
        }
        w.bytes(self.ticket_id.as_bytes());
        w.i64(self.issued_at);
        w.i64(self.expires_at);
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, TicketError> {
        let mut r = Reader::new(bytes);
        let version = r.u8()?;
        if !matches!(version, TICKET_VERSION | VISITOR_TICKET_VERSION) {
            return Err(DecodeError::UnknownVersion(version).into());
        }
        let audience = Audience::from_wire(r.u8()?)?;
        let has_cell = r.u8()?;
        let _cell_value = r.u16()?;
        if has_cell != 0 {
            return Err(DecodeError::UnknownTag { field: "cell", value: has_cell }.into());
        }
        let holder = if version == TICKET_VERSION {
            TicketHolder::Account { account: AccountId::from_bytes(r.array()?), device_key: DeviceKeyFingerprint::from_bytes(r.array()?) }
        } else {
            TicketHolder::Visitor(VisitorAddress::from_bytes(r.array()?))
        };
        let claims = TicketClaims {
            audience,
            holder,
            ticket_id: TicketId::from_bytes(r.array()?),
            issued_at: r.i64()?,
            expires_at: r.i64()?,
        };
        r.finish()?;
        claims.check_shape()?;
        Ok(claims)
    }

    pub fn check(&self, target: TicketTarget, now: i64) -> Result<(), TicketError> {
        if self.audience != target.audience() {
            return Err(TicketError::WrongAudience);
        }
        if self.issued_at > now.saturating_add(TICKET_MAX_SKEW_SECS) {
            return Err(TicketError::NotYetValid);
        }
        if now >= self.expires_at {
            return Err(TicketError::Expired);
        }
        Ok(())
    }

    fn check_shape(&self) -> Result<(), TicketError> {
        if self.expires_at.checked_sub(self.issued_at).is_none_or(|lifetime| lifetime <= 0 || lifetime > TICKET_LIFETIME_SECS) {
            return Err(TicketError::LifetimeTooLong);
        }
        Ok(())
    }
}

#[cfg(feature = "sign")]
fn signing_input(claims: &[u8]) -> Vec<u8> {
    [TICKET_SIGNING_CONTEXT, claims].concat()
}

#[cfg(feature = "sign")]
pub struct TicketSigner {
    key_pair: Ed25519KeyPair,
    visitor_key: hmac::Key,
}

#[cfg(feature = "sign")]
impl TicketSigner {
    pub fn from_seed(seed: &[u8; 32]) -> Result<Self, ring::error::KeyRejected> {
        let key_pair = Ed25519KeyPair::from_seed_unchecked(seed)?;
        let derived = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, seed), VISITOR_ADDRESS_CONTEXT);
        Ok(TicketSigner { key_pair, visitor_key: hmac::Key::new(hmac::HMAC_SHA256, derived.as_ref()) })
    }

    pub fn visitor_address(&self, address: IpAddr) -> VisitorAddress {
        let tag = match address {
            IpAddr::V4(v4) => hmac::sign(&self.visitor_key, &v4.octets()),
            IpAddr::V6(v6) => hmac::sign(&self.visitor_key, &v6.octets()),
        };
        let mut out = [0u8; 16];
        out.copy_from_slice(&tag.as_ref()[..16]);
        VisitorAddress(out)
    }

    pub fn public_key(&self) -> TicketPublicKey {
        let mut out = [0u8; 32];
        out.copy_from_slice(self.key_pair.public_key().as_ref());
        TicketPublicKey(out)
    }

    pub fn sign(&self, claims: &TicketClaims) -> String {
        let bytes = claims.to_bytes();
        let signature = self.key_pair.sign(&signing_input(&bytes));
        format!("{}.{}", encode_base64url(&bytes), encode_base64url(signature.as_ref()))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TicketPublicKey([u8; 32]);

base64url_bytes!(TicketPublicKey, 32, "ticketPublicKey");

impl TicketPublicKey {
    #[cfg(feature = "sign")]
    pub fn verify(&self, text: &str, target: TicketTarget, now: i64) -> Result<TicketClaims, TicketError> {
        if text.len() > TICKET_TEXT_MAX_BYTES {
            return Err(DecodeError::BadText { field: "ticket" }.into());
        }
        let (claims_text, signature_text) = text.split_once('.').ok_or(DecodeError::BadText { field: "ticket" })?;
        let claims_bytes = decode_base64url(claims_text, "ticket")?;
        let signature = decode_base64url(signature_text, "ticket")?;
        UnparsedPublicKey::new(&ED25519, &self.0).verify(&signing_input(&claims_bytes), &signature).map_err(|_| TicketError::BadSignature)?;
        let claims = TicketClaims::from_bytes(&claims_bytes)?;
        claims.check(target, now)?;
        Ok(claims)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct TicketRequest {
    pub audience: Audience,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl TicketRequest {
    pub fn signing_input(audience: Audience, signed_at_ms: i64) -> String {
        format!("tikk-ticket-request-v1\n{}\n{signed_at_ms}", audience.label())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct TicketGrant {
    pub ticket: SecretText,
    pub audience: Audience,
    #[ts(type = "number")]
    pub expires_at: i64,
}
