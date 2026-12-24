pub mod ai;
mod account_closure_sqlite;
mod ai_sqlite;
mod attendance_cache;
mod attendance_sqlite;
mod audit_sqlite;
mod change_hub;
mod documents_sqlite;
pub(crate) mod email_login_sqlite;
mod key_owner;
mod key_owner_sqlite;
pub(crate) mod login_sqlite;
mod order_intents;
mod order_intents_sqlite;
mod session_cache;
mod sqlite;
mod sqlite_check;
mod sqlite_new_file;
mod sqlite_restore;
mod sqlite_stats;
mod sqlite_writer;

use std::collections::{HashMap, HashSet};

use crate::documents::DocumentRow;
use crate::secrets::Secret;
use contract::SymbolCode;
use contract::audit::{AuditEvent, AuditPage};
use contract::device::{DeviceKeyFingerprint, DevicePublicKey};
use contract::documents::{DocumentChange, DocumentChanges, DocumentKind, StoredDocument};
use contract::heatmap_catalog::{CatalogSymbolReason, CatalogTheme, CatalogThemeChange, HeatmapCatalog, HeatmapCatalogChanges};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use contract::vault_blob::VaultBlobView;

pub(crate) use audit_sqlite::append_audit_in;
pub use change_hub::{ACCOUNT_CHANGE_CAPACITY, ChangeHub, ChangeSubscription};
pub use key_owner::{KeyOwnerBeatOutcome, KeyOwnerClaimOutcome, KeyOwnerPrior, KeyOwnerRequest, KeyOwnerTransition};
pub use order_intents::{NewOrderIntent, ORDER_LEDGER_WINDOW_MS, OrderIntentOutcome, OrderLedgerRead, OrderResultOutcome, OrderSendStartOutcome, OrderDiagnosticOutcome};
pub use session_cache::{SESSION_CACHE_SECONDS, SessionCacheStats};
pub use sqlite::SqliteStore as Store;
pub(crate) use sqlite::encode_error;
pub use sqlite_check::{CheckError, Verified, verify_database};
pub use sqlite_restore::{RESTORE_VERSION_JUMP, RestoreError, restore_database};
pub use sqlite_stats::{Histogram, StorageStats};
pub use sqlite_writer::GroupCommit;
pub(crate) use sqlite_writer::Verdict;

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
    pub offer_hash: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdentityEntry {
    Existing(AccountId),
    Created(AccountId),
    Paused,
    Full,
}

pub const NICKNAME_MIN_CHARS: usize = 1;
pub const NICKNAME_MAX_CHARS: usize = 100;
pub const EMAIL_MIN_CHARS: usize = 3;
pub const EMAIL_MAX_CHARS: usize = 254;

#[derive(Clone, Default, PartialEq, Eq)]
pub struct AccountProfile {
    pub nickname: Option<String>,
    pub email: Option<String>,
}

impl AccountProfile {
    pub fn new(nickname: Option<String>, email: Option<String>) -> Self {
        Self { nickname: clean_nickname(nickname), email: clean_email(email) }
    }
}

impl std::fmt::Debug for AccountProfile {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("AccountProfile").field("nickname", &self.nickname.is_some()).field("email", &self.email.is_some()).finish()
    }
}

pub fn clean_nickname(value: Option<String>) -> Option<String> {
    clean_profile_field(value, NICKNAME_MIN_CHARS, NICKNAME_MAX_CHARS)
}

pub fn clean_email(value: Option<String>) -> Option<String> {
    clean_profile_field(value, EMAIL_MIN_CHARS, EMAIL_MAX_CHARS)
}

fn clean_profile_field(value: Option<String>, min_chars: usize, max_chars: usize) -> Option<String> {
    let trimmed = value?.trim().to_owned();
    let count = trimmed.chars().count();
    let usable = (min_chars..=max_chars).contains(&count) && !trimmed.chars().any(char::is_control);
    usable.then_some(trimmed)
}

#[derive(Clone, Default, PartialEq, Eq)]
pub enum FieldUpdate {
    #[default]
    Clear,
    Keep,
    Set(String),
}

impl FieldUpdate {
    pub fn from_option(value: Option<String>) -> Self {
        match value {
            Some(text) => FieldUpdate::Set(text),
            None => FieldUpdate::Clear,
        }
    }

    pub(crate) fn into_sql(self) -> (bool, Option<String>) {
        match self {
            FieldUpdate::Clear => (true, None),
            FieldUpdate::Keep => (false, None),
            FieldUpdate::Set(value) => (true, Some(value)),
        }
    }
}

impl std::fmt::Debug for FieldUpdate {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FieldUpdate::Clear => formatter.write_str("Clear"),
            FieldUpdate::Keep => formatter.write_str("Keep"),
            FieldUpdate::Set(_) => formatter.write_str("Set(***)"),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProfileUpdate {
    pub nickname: FieldUpdate,
    pub email: FieldUpdate,
}

impl ProfileUpdate {
    pub fn from_profile(profile: AccountProfile) -> Self {
        Self { nickname: FieldUpdate::from_option(profile.nickname), email: FieldUpdate::from_option(profile.email) }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SignupGate {
    #[default]
    Open,
    Paused,
}

impl SignupGate {
    pub const fn as_str(self) -> &'static str {
        match self {
            SignupGate::Open => "open",
            SignupGate::Paused => "paused",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "open" => Some(SignupGate::Open),
            "paused" => Some(SignupGate::Paused),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SignupSettings {
    pub gate: SignupGate,
    pub max_accounts: Option<u32>,
}

pub const TERMS_VERSION_MAX_CHARS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TermsVersion(String);

impl TermsVersion {
    pub fn parse(text: &str) -> Option<Self> {
        let usable = (1..=TERMS_VERSION_MAX_CHARS).contains(&text.chars().count()) && !text.chars().any(char::is_control);
        usable.then(|| Self(text.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TermsAcceptance {
    pub version: TermsVersion,
    pub accepted_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    pub account: AccountId,
    pub provider: LoginProvider,
    pub linked_providers: Vec<LoginProvider>,
    pub created_at: i64,
    pub device_key: Option<DevicePublicKey>,
    pub profile: AccountProfile,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureMark {
    Ticket,
    Vault,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultBlobWrite {
    Written,
    Conflict(Option<VaultBlobView>),
    AccountNotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CatalogPublishVia {
    Session,
    Cli,
}

impl CatalogPublishVia {
    pub const fn as_str(self) -> &'static str {
        match self {
            CatalogPublishVia::Session => "session",
            CatalogPublishVia::Cli => "cli",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "session" => Some(CatalogPublishVia::Session),
            "cli" => Some(CatalogPublishVia::Cli),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CatalogPublisher {
    Session { account: AccountId, device_key: Option<DeviceKeyFingerprint> },
    Cli,
}

impl CatalogPublisher {
    pub const fn via(self) -> CatalogPublishVia {
        match self {
            CatalogPublisher::Session { .. } => CatalogPublishVia::Session,
            CatalogPublisher::Cli => CatalogPublishVia::Cli,
        }
    }

    pub const fn account(self) -> Option<AccountId> {
        match self {
            CatalogPublisher::Session { account, .. } => Some(account),
            CatalogPublisher::Cli => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogVersionRecord {
    pub version: i64,
    pub themes: Vec<CatalogTheme>,
    pub published_at_ms: i64,
    pub published_by: Option<AccountId>,
    pub via: CatalogPublishVia,
    pub note: Option<String>,
    pub added: i32,
    pub removed: i32,
    pub changed: i32,
    pub reasons: Vec<CatalogSymbolReason>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CatalogPublishOutcome {
    Published(HeatmapCatalog),
    Conflict(HeatmapCatalog),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CatalogDiffCounts {
    pub(crate) added: u16,
    pub(crate) removed: u16,
    pub(crate) changed: u16,
}

pub(crate) fn catalog_diff_counts(before: &[CatalogTheme], after: &[CatalogTheme]) -> CatalogDiffCounts {
    let before_map: HashMap<&str, &[SymbolCode]> = before.iter().map(|theme| (theme.name.as_str(), theme.symbols.as_slice())).collect();
    let after_names: HashSet<&str> = after.iter().map(|theme| theme.name.as_str()).collect();
    let mut added: u16 = 0;
    let mut changed: u16 = 0;
    for theme in after {
        match before_map.get(theme.name.as_str()) {
            None => added = added.saturating_add(1),
            Some(previous) if *previous != theme.symbols.as_slice() => changed = changed.saturating_add(1),
            Some(_) => {}
        }
    }
    let removed = u16::try_from(before.iter().filter(|theme| !after_names.contains(theme.name.as_str())).count()).unwrap_or(u16::MAX);
    CatalogDiffCounts { added, removed, changed }
}

pub(crate) fn compute_catalog_changes(since: i64, current: HeatmapCatalog, base_themes: Vec<CatalogTheme>, version_reasons: Vec<Vec<CatalogSymbolReason>>) -> HeatmapCatalogChanges {
    let base_by_name: HashMap<&str, &CatalogTheme> = base_themes.iter().map(|theme| (theme.name.as_str(), theme)).collect();
    let current_names: HashSet<&str> = current.themes.iter().map(|theme| theme.name.as_str()).collect();
    let added_themes: Vec<CatalogTheme> = current.themes.iter().filter(|theme| !base_by_name.contains_key(theme.name.as_str())).cloned().collect();
    let removed_themes: Vec<CatalogTheme> = base_themes.iter().filter(|theme| !current_names.contains(theme.name.as_str())).cloned().collect();
    let mut changed_themes = Vec::new();
    for theme in &current.themes {
        let Some(base) = base_by_name.get(theme.name.as_str()) else { continue };
        let base_symbols: HashSet<&SymbolCode> = base.symbols.iter().collect();
        let current_symbols: HashSet<&SymbolCode> = theme.symbols.iter().collect();
        let added: Vec<SymbolCode> = theme.symbols.iter().filter(|symbol| !base_symbols.contains(symbol)).cloned().collect();
        let removed: Vec<SymbolCode> = base.symbols.iter().filter(|symbol| !current_symbols.contains(symbol)).cloned().collect();
        if !added.is_empty() || !removed.is_empty() {
            changed_themes.push(CatalogThemeChange { name: theme.name.clone(), added, removed });
        }
    }
    let mut latest_reasons: HashMap<(String, SymbolCode), CatalogSymbolReason> = HashMap::new();
    for entries in version_reasons {
        for entry in entries {
            latest_reasons.insert((entry.theme.clone(), entry.symbol.clone()), entry);
        }
    }
    let added_pairs = added_themes
        .iter()
        .flat_map(|theme| theme.symbols.iter().map(move |symbol| (theme.name.as_str(), symbol)))
        .chain(changed_themes.iter().flat_map(|change| change.added.iter().map(move |symbol| (change.name.as_str(), symbol))));
    let reasons = added_pairs.filter_map(|(name, symbol)| latest_reasons.remove(&(name.to_owned(), symbol.clone()))).collect();
    HeatmapCatalogChanges { since, version: current.version, updated_at_ms: current.updated_at_ms, added_themes, removed_themes, changed_themes, reasons }
}

pub(crate) fn catalog_audit_event(version: i64, themes: &[CatalogTheme], diff: CatalogDiffCounts) -> AuditEvent {
    let theme_count = u16::try_from(themes.len()).unwrap_or(u16::MAX);
    let symbol_count = u16::try_from(themes.iter().map(|theme| theme.symbols.len()).sum::<usize>()).unwrap_or(u16::MAX);
    AuditEvent::HeatmapCatalogPublished {
        version,
        themes: theme_count,
        symbols: symbol_count,
        added: diff.added,
        removed: diff.removed,
        changed: diff.changed,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceBind {
    Bound,
    AlreadyBound,
    OtherKeyBound,
    NoSession,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountChange {
    pub account: AccountId,
    pub change: DocumentChange,
}

pub(crate) const KIND_FULL: &str = "이 종류의 문서가 상한 개수에 도달했습니다";

#[derive(Debug, Clone, PartialEq)]
pub enum DocumentOutcome {
    Written(StoredDocument),
    Conflict(Option<StoredDocument>),
    Gone,
    NotFound,
    Invalid(&'static str),
    AccountFull,
}

fn stored(kind: DocumentKind, id: &str, row: &DocumentRow, updated_at_ms: i64) -> StoredDocument {
    StoredDocument { kind, id: id.to_owned(), version: row.version, deleted: row.deleted, body: row.body.clone(), updated_at_ms }
}

fn resync_page(head: i64) -> DocumentChanges {
    DocumentChanges { changes: Vec::new(), cursor: head, more: false, head, resync: true }
}

fn page(mut changes: Vec<DocumentChange>, after: i64, limit: usize, head: i64) -> DocumentChanges {
    let more = changes.len() > limit;
    changes.truncate(limit);
    let cursor = changes.last().map_or(after.min(head), |change| change.seq);
    DocumentChanges { changes, cursor, more, head, resync: false }
}

fn audit_page_of(account: AccountId, mut records: Vec<contract::audit::AuditRecord>, after: i64, limit: usize, head_seq: i64, head_hash: contract::audit::AuditHash) -> AuditPage {
    let more = records.len() > limit;
    records.truncate(limit);
    let cursor = records.last().map_or(after.min(head_seq), |record| record.seq);
    AuditPage { account, records, cursor, more, head_seq, head_hash }
}

fn session_expired(now: i64, created_at: i64, last_used_at: i64) -> bool {
    now - last_used_at >= SESSION_IDLE_SECONDS || now - created_at >= SESSION_ABSOLUTE_SECONDS
}
