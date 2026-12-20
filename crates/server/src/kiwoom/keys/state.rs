use std::fmt;

use super::factory::Lane;
use crate::api::{Broker, RegisteredIp};
use crate::config::KiwoomCredentials;
use crate::kis::link::KisLane;
use crate::kiwoom::auth::Halt;
use crate::kiwoom::key_file::{KEY_LIMIT, KeyId, KeyList, KeyOrigin, KeyPaths, StoredKey};
use crate::kiwoom::private_file::FileError;
use super::kis_account::KisAccountSettings;

static NEXT_SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub(super) fn next_serial() -> u64 {
    NEXT_SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyBlock {
    TokenRejected,
    IpNotRegistered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyUnusable {
    Disabled,
    Blocked(KeyBlock),
    IpHalt,
}

#[derive(Debug)]
pub enum KeyError {
    Limit,
    DuplicateAppKey,
    DuplicateAccount,
    AccountRequired,
    NotKis,
    UnsupportedBroker,
    Alias(&'static str),
    Unknown,
    EnvReadOnly,
    NoStore,
    File(FileError),
}

impl fmt::Display for KeyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeyError::Limit => write!(f, "키는 {KEY_LIMIT}개까지 등록할 수 있습니다"),
            KeyError::DuplicateAppKey => f.write_str("이미 등록한 앱키입니다"),
            KeyError::DuplicateAccount => f.write_str("같은 계좌번호의 한투 키가 이미 있습니다"),
            KeyError::AccountRequired => f.write_str("한투 키는 계좌번호를 넣어야 더할 수 있습니다"),
            KeyError::NotKis => f.write_str("계좌번호와 HTS ID는 한투 키에만 넣습니다"),
            KeyError::UnsupportedBroker => f.write_str("토스 키는 로컬 서버에서 지원하지 않습니다"),
            KeyError::Alias(reason) => f.write_str(reason),
            KeyError::Unknown => f.write_str("그 키가 없습니다"),
            KeyError::EnvReadOnly => f.write_str(".env에서 읽은 키라 화면에서 바꿀 수 없습니다"),
            KeyError::NoStore => f.write_str("키 파일 위치가 정해지지 않았습니다"),
            KeyError::File(e) => write!(f, "키 파일에 쓰지 못했습니다: {e}"),
        }
    }
}

#[derive(Clone)]
pub(super) enum EntryLane {
    Kiwoom(Lane),
    Kis(KisLane),
}

impl EntryLane {
    pub(super) fn disconnect(&self) {
        match self {
            EntryLane::Kiwoom(lane) => lane.link.disconnect(),
            EntryLane::Kis(lane) => lane.link.disconnect(),
        }
    }

    pub(super) fn connect_at_start(&self) {
        match self {
            EntryLane::Kiwoom(lane) => lane.link.connect_at_start(),
            EntryLane::Kis(lane) => lane.link.connect_at_start(),
        }
    }
}

pub(super) struct Entry {
    pub(super) serial: u64,
    pub(super) id: KeyId,
    pub(super) alias: String,
    pub(super) origin: KeyOrigin,
    pub(super) broker: Broker,
    pub(super) credentials: KiwoomCredentials,
    pub(super) paths: KeyPaths,
    pub(super) lane: EntryLane,
    pub(super) registered_ip: Option<RegisteredIp>,
    pub(super) account: KisAccountSettings,
    pub(super) disabled: bool,
}

impl Entry {
    pub(super) fn stored(&self) -> StoredKey {
        StoredKey { id: self.id.clone(), alias: self.alias.clone(), broker: self.broker, credentials: self.credentials.clone(), account: self.account.clone(), disabled: self.disabled }
    }

    pub(super) fn halt(&self) -> Option<Halt> {
        self.kiwoom_lane().and_then(|lane| lane.rest.auth().halted())
    }

    pub(super) fn block(&self) -> Option<KeyBlock> {
        let halt = self.halt()?;
        if halt.is_8050() {
            Some(KeyBlock::IpNotRegistered)
        } else {
            halt.is_token_rejected().then_some(KeyBlock::TokenRejected)
        }
    }

    pub(super) fn usable(&self) -> bool {
        !self.disabled && self.halt().is_none()
    }

    pub(super) fn kiwoom_lane(&self) -> Option<&Lane> {
        match &self.lane {
            EntryLane::Kiwoom(lane) => Some(lane),
            EntryLane::Kis(_) => None,
        }
    }
}

pub(super) struct Inner {
    pub(super) entries: Vec<Entry>,
    pub(super) market: Option<KeyId>,
    pub(super) market_lane_holder: Option<KeyId>,
    pub(super) idle_registered_ip: Option<RegisteredIp>,
    pub(super) ip_halt: Option<i64>,
    pub(super) ip_spread: Vec<KeyId>,
    pub(super) reconnecting_ip_halt: usize,
}

pub(super) struct Desired {
    pub(super) market: Option<KeyId>,
    pub(super) holder: Option<usize>,
}

impl Inner {
    pub(super) fn file_list(&self) -> KeyList {
        KeyList {
            keys: self.entries.iter().filter(|entry| entry.origin == KeyOrigin::File).map(Entry::stored).collect(),
            disabled_env: self.entries.iter().filter(|entry| entry.origin == KeyOrigin::Env && entry.disabled).map(|entry| entry.id.clone()).collect(),
        }
    }

    pub(super) fn desired(&self, removing: Option<&KeyId>) -> Desired {
        let alive = |entry: &Entry| Some(&entry.id) != removing;
        let usable_kiwoom = self.entries.iter().position(|entry| alive(entry) && entry.broker == Broker::Kiwoom && entry.usable());
        let current_holder = self.market_lane_holder.as_ref().and_then(|holder| self.entries.iter().position(|entry| entry.id == *holder)).filter(|&at| alive(&self.entries[at]) && !self.entries[at].disabled);
        let enabled_kiwoom = || self.entries.iter().position(|entry| alive(entry) && entry.broker == Broker::Kiwoom && !entry.disabled);
        let holder = usable_kiwoom.or(current_holder).or_else(enabled_kiwoom);
        let usable_kis = || self.entries.iter().find(|entry| alive(entry) && entry.broker == Broker::Kis && entry.usable());
        let market = usable_kiwoom
            .map(|at| self.entries[at].id.clone())
            .or_else(|| usable_kis().map(|entry| entry.id.clone()))
            .or_else(|| holder.map(|at| self.entries[at].id.clone()));
        Desired { market, holder }
    }

    pub(super) fn position(&self, id: &KeyId) -> Result<usize, KeyError> {
        self.entries.iter().position(|entry| entry.id == *id).ok_or(KeyError::Unknown)
    }

    pub(super) fn file_position(&self, id: &KeyId) -> Result<usize, KeyError> {
        let at = self.position(id)?;
        if self.entries[at].origin == KeyOrigin::Env { Err(KeyError::EnvReadOnly) } else { Ok(at) }
    }

    pub(super) fn has_app_key(&self, broker: Broker, app_key: &str, except: Option<&KeyId>) -> bool {
        self.entries.iter().any(|entry| entry.broker == broker && Some(&entry.id) != except && entry.credentials.app_key.expose() == app_key)
    }

    pub(super) fn has_account(&self, account: &KisAccountSettings, except: Option<&KeyId>) -> bool {
        let Some(number) = account.number.as_ref() else { return false };
        self.entries.iter().any(|entry| entry.broker == Broker::Kis && Some(&entry.id) != except && entry.account.number.as_ref() == Some(number))
    }

    pub(super) fn count(&self, broker: Broker) -> usize {
        self.entries.iter().filter(|entry| entry.broker == broker).count()
    }

    pub(super) fn source_is_kiwoom(&self) -> bool {
        self.market.as_ref().and_then(|market| self.entries.iter().find(|entry| entry.id == *market)).is_none_or(|entry| entry.broker == Broker::Kiwoom)
    }
}
