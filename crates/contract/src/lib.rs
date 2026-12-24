pub mod audit;
pub mod client_device;
pub mod broker_profile;
pub mod device;
pub mod documents;
pub mod email_login;
pub mod envelope;
pub mod feed;
pub mod gateway;
pub mod heatmap_catalog;
pub mod ingest;
pub mod key_owner;
pub mod ops;
pub mod order_diagnostic;
pub mod orders_user;
pub mod secret;
pub mod session;
pub mod source;
pub mod ticket;
pub mod vault_blob;
mod wire;

pub use wire::{DecodeError, EncodeError};

use std::fmt;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const SYMBOL_CODE_MAX_BYTES: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, export_to = "contract/", type = "string")]
pub struct SymbolCode(String);

impl SymbolCode {
    pub fn parse(text: &str) -> Result<Self, DecodeError> {
        let valid = (1..=SYMBOL_CODE_MAX_BYTES).contains(&text.len())
            && text.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b':');
        if valid { Ok(SymbolCode(text.to_owned())) } else { Err(DecodeError::BadText { field: "symbol" }) }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for SymbolCode {
    type Error = DecodeError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        SymbolCode::parse(&value)
    }
}

impl From<SymbolCode> for String {
    fn from(value: SymbolCode) -> Self {
        value.0
    }
}

impl fmt::Display for SymbolCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum Broker {
    Kiwoom,
    Kis,
    Toss,
}

impl Broker {
    pub const fn wire(self) -> u8 {
        self.profile().wire
    }

    pub const fn label(self) -> &'static str {
        match self {
            Broker::Kiwoom => "kiwoom",
            Broker::Kis => "kis",
            Broker::Toss => "toss",
        }
    }
}
