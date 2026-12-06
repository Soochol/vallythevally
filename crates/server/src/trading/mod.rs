mod accounts;
pub mod auto_orders;
mod entry_context;
mod entry_intraday;
pub mod forensics;
mod history;
mod journal;
mod kis;
mod kis_account;
mod memory;
mod order_audit;
mod orders;
mod request;
mod routes;
mod service;
mod switch;
mod tick;
mod tr;

pub use routes::routes;
pub use accounts::Accounts;
pub use auto_orders::{AutoOrderBroadcast, AutoOrderEngine};
pub use orders::{AccountReadiness, PlacedOrder};
pub use service::{AccountChanged, Trading, TradingError};
pub use switch::{ORDER_SWITCH_FILE_NAME, SwitchStore};
pub use kis_account::{HtsId, KisAccountNumber, KisAccountSettings};
pub use tr::{KisTradingApiId, TradingApiId};

#[cfg(test)]
mod accounts_tests;
#[cfg(test)]
mod command_tests;
#[cfg(test)]
mod order_audit_tests;
#[cfg(test)]
mod kis_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod entry_context_tests;
#[cfg(test)]
mod entry_intraday_tests;
