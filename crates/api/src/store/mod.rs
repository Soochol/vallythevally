mod memory;
mod postgres;

use crate::config::CellPlan;
use crate::secrets::Secret;
use contract::device::DevicePublicKey;
use contract::session::LoginProvider;
use contract::ticket::{AccountId, CellId};

pub use memory::MemoryStore;
pub use postgres::PgStore;

pub const PENDING_LOGIN_SECONDS: i64 = 10 * 60;
pub const SESSION_IDLE_SECONDS: i64 = 30 * 24 * 60 * 60;
pub const SESSION_ABSOLUTE_SECONDS: i64 = 90 * 24 * 60 * 60;
pub const SESSION_TOUCH_SECONDS: i64 = 60 * 60;

pub struct NewPendingLogin<'a> {
    pub idp_state: &'a str,
    pub provider: LoginProvider,
    pub browser_secret: &'a str,
    pub nonce: &'a str,
    pub idp_code_verifier: Option<&'a str>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PendingLoginSlot {
    Granted,
    Full,
}

pub struct PendingLogin {
    pub nonce: String,
    pub idp_code_verifier: Option<Secret>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountSlot {
    Existing(AccountId),
    Created(AccountId),
    Full,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    pub account: AccountId,
    pub provider: LoginProvider,
    pub created_at: i64,
    pub device_key: Option<DevicePublicKey>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceBind {
    Bound,
    AlreadyBound,
    OtherKeyBound,
    NoSession,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellSlot {
    Assigned(CellId),
    Full,
}

fn session_expired(now: i64, created_at: i64, last_used_at: i64) -> bool {
    now - last_used_at >= SESSION_IDLE_SECONDS || now - created_at >= SESSION_ABSOLUTE_SECONDS
}

fn least_loaded_cell(plan: CellPlan, load: impl Fn(CellId) -> u32) -> Option<CellId> {
    plan.ids().map(|cell| (load(cell), cell)).filter(|(count, _)| *count < plan.capacity()).min().map(|(_, cell)| cell)
}

#[derive(Clone)]
pub enum Store {
    Memory(MemoryStore),
    Postgres(PgStore),
}

macro_rules! dispatch {
    ($self:ident.$method:ident($($arg:expr),*)) => {
        match $self {
            Store::Memory(store) => Ok(store.$method($($arg),*)),
            Store::Postgres(store) => store.$method($($arg),*).await,
        }
    };
}

impl Store {
    pub fn memory() -> Store {
        Store::Memory(MemoryStore::default())
    }

    pub async fn postgres(url: &str) -> Result<Store, sqlx::Error> {
        PgStore::connect(url).await.map(Store::Postgres)
    }

    pub async fn purge_expired(&self, now: i64) -> Result<(), sqlx::Error> {
        dispatch!(self.purge_expired(now))
    }

    pub async fn insert_pending_login(&self, pending: NewPendingLogin<'_>, now: i64, limit: u32) -> Result<PendingLoginSlot, sqlx::Error> {
        dispatch!(self.insert_pending_login(pending, now, limit))
    }

    pub async fn take_pending_login(&self, provider: LoginProvider, idp_state: &str, browser_secret: &str, now: i64) -> Result<Option<PendingLogin>, sqlx::Error> {
        dispatch!(self.take_pending_login(provider, idp_state, browser_secret, now))
    }

    pub async fn account_for_identity(&self, provider: LoginProvider, subject: &str, now: i64, max_accounts: u32) -> Result<AccountSlot, sqlx::Error> {
        dispatch!(self.account_for_identity(provider, subject, now, max_accounts))
    }

    pub async fn insert_session(&self, session: &str, account: AccountId, now: i64) -> Result<(), sqlx::Error> {
        dispatch!(self.insert_session(session, account, now))
    }

    pub async fn touch_session(&self, session: &str, now: i64) -> Result<Option<SessionRecord>, sqlx::Error> {
        dispatch!(self.touch_session(session, now))
    }

    pub async fn bind_device_key(&self, session: &str, key: DevicePublicKey) -> Result<DeviceBind, sqlx::Error> {
        dispatch!(self.bind_device_key(session, key))
    }

    pub async fn advance_ticket_mark(&self, session: &str, signed_at_ms: i64) -> Result<bool, sqlx::Error> {
        dispatch!(self.advance_ticket_mark(session, signed_at_ms))
    }

    pub async fn revoke_session(&self, session: &str) -> Result<(), sqlx::Error> {
        dispatch!(self.revoke_session(session))
    }

    pub async fn delete_account(&self, account: AccountId) -> Result<(), sqlx::Error> {
        dispatch!(self.delete_account(account))
    }

    pub async fn assign_cell(&self, account: AccountId, plan: CellPlan) -> Result<CellSlot, sqlx::Error> {
        dispatch!(self.assign_cell(account, plan))
    }
}
