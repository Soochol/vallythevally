pub mod ai;
mod account_closure_sqlite;
mod ai_memory;
mod ai_pg;
mod ai_sqlite;
mod audit_sqlite;
mod documents_sqlite;
mod gateway_drain;
mod key_owner;
mod key_owner_pg;
mod key_owner_sqlite;
mod memory;
mod order_intents;
mod order_intents_pg;
mod order_intents_sqlite;
mod pg_to_sqlite;
mod postgres;
mod sqlite;
mod sqlite_check;
mod sqlite_new_file;
mod sqlite_restore;
mod sqlite_stats;
mod sqlite_writer;

use crate::config::CellPlan;
use ai::{AiAdmission, AiBudget, AiLimitOverride, AiQuotaKey, AiReserveRequest, AiUsage};
use server::script_assist::ledger::Spend;
use crate::documents::{DocumentRow, Mutation};
use crate::secrets::Secret;
use contract::accumulate::AccumulateRunRecord;
use contract::audit::{AuditEvent, AuditPage, OrderAuditResult};
use contract::order_diagnostic::OrderDiagnostic;
use contract::gateway::IdempotencyKey;
use contract::device::{DeviceKeyFingerprint, DevicePublicKey};
use contract::documents::{DocumentChange, DocumentChanges, DocumentKind, StoredDocument};
use contract::heatmap_catalog::{CatalogTheme, HeatmapCatalog};
use contract::key_owner::{KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace, KeyOwnerView};
use tokio::sync::broadcast;
use contract::session::LoginProvider;
use contract::Broker;
use contract::ticket::{AccountId, CellId};
use contract::vault_blob::{VaultBlob, VaultBlobView};

pub use gateway_drain::{GATEWAY_EVENT_TYPES, GatewayDrain};
#[cfg(test)]
pub(crate) use gateway_drain::is_gateway_event;
pub use key_owner::{KeyOwnerBeatOutcome, KeyOwnerClaimOutcome, KeyOwnerPrior, KeyOwnerRequest, KeyOwnerTransition};
pub use memory::MemoryStore;
pub use order_intents::{NewOrderIntent, ORDER_LEDGER_WINDOW_MS, OrderIntentOutcome, OrderLedgerRead, OrderResultOutcome, OrderSendStartOutcome, OrderDiagnosticOutcome};
pub use postgres::PgStore;
pub use sqlite::SqliteStore;
pub use pg_to_sqlite::{MigrateError, Migrated, migrate_postgres, verify_copy};
pub use sqlite_check::{CheckError, Verified, verify_database};
pub use sqlite_restore::{RESTORE_VERSION_JUMP, RestoreError, restore_database};
pub use sqlite_stats::{Histogram, StorageStats};
pub use sqlite_writer::GroupCommit;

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

    pub(crate) fn apply(self, target: &mut Option<String>) {
        match self {
            FieldUpdate::Clear => *target = None,
            FieldUpdate::Keep => {}
            FieldUpdate::Set(value) => *target = Some(value),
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

    pub(crate) fn apply(self, target: &mut AccountProfile) {
        self.nickname.apply(&mut target.nickname);
        self.email.apply(&mut target.email);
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
    let before_map: std::collections::HashMap<&str, &[contract::SymbolCode]> = before.iter().map(|theme| (theme.name.as_str(), theme.symbols.as_slice())).collect();
    let after_names: std::collections::HashSet<&str> = after.iter().map(|theme| theme.name.as_str()).collect();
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredLease {
    pub device_key: DeviceKeyFingerprint,
    pub envelope: String,
    pub expires_at_ms: i64,
    pub granted_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceBind {
    Bound,
    AlreadyBound,
    OtherKeyBound,
    NoSession,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimOrigin {
    App,
    Server,
}

impl ClaimOrigin {
    pub const fn as_str(self) -> &'static str {
        match self {
            ClaimOrigin::App => "app",
            ClaimOrigin::Server => "server",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "app" => Some(ClaimOrigin::App),
            "server" => Some(ClaimOrigin::Server),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccumulateClaim {
    pub plan: contract::accumulate::AccumulatePlan,
    pub origin: ClaimOrigin,
    pub claimant: Option<DeviceKeyFingerprint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ClaimStep {
    Write,
    Answer(ClaimOutcome),
}

impl ClaimStep {
    pub(super) fn of(held: Option<AccumulateClaim>, wanted: AccumulateClaim, stale: Option<contract::accumulate::AccumulatePlan>) -> Self {
        let Some(held) = held else { return ClaimStep::Write };
        match (held.origin, wanted.origin) {
            (ClaimOrigin::App, ClaimOrigin::App) if wanted.claimant.is_some() && held.claimant == wanted.claimant => ClaimStep::Write,
            (ClaimOrigin::Server, ClaimOrigin::Server) if stale == Some(held.plan) => ClaimStep::Write,
            (ClaimOrigin::Server, ClaimOrigin::Server) => ClaimStep::Answer(ClaimOutcome::Claimed(held.plan)),
            _ => ClaimStep::Answer(ClaimOutcome::OwnedByOther(held)),
        }
    }
}

pub(super) const RELEASE_APP_CLAIM: &str = "DELETE FROM accumulate_claims WHERE account_id = $1 AND rule_id = $2 AND run_date = $3 AND origin = 'app' AND NOT EXISTS (SELECT 1 FROM accumulate_runs WHERE account_id = $1 AND rule_id = $2 AND run_date = $3)";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimOutcome {
    Claimed(contract::accumulate::AccumulatePlan),
    OwnedByOther(AccumulateClaim),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellSlot {
    Assigned(CellId),
    Full,
}

pub const CHANGE_CHANNEL_CAPACITY: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountChange {
    pub account: AccountId,
    pub change: DocumentChange,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangeSignal {
    Change(AccountChange),
    Resync,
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

fn audit_page_of(mut records: Vec<contract::audit::AuditRecord>, after: i64, limit: usize, head_seq: i64, head_hash: contract::audit::AuditHash) -> AuditPage {
    let more = records.len() > limit;
    records.truncate(limit);
    let cursor = records.last().map_or(after.min(head_seq), |record| record.seq);
    AuditPage { records, cursor, more, head_seq, head_hash }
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
    Sqlite(SqliteStore),
}

macro_rules! dispatch {
    ($self:ident.$method:ident($($arg:expr),*)) => {
        match $self {
            Store::Memory(store) => Ok(store.$method($($arg),*)),
            Store::Postgres(store) => store.$method($($arg),*).await,
            Store::Sqlite(store) => store.$method($($arg),*).await,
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

    pub async fn sqlite(path: &std::path::Path, group_commit: GroupCommit) -> Result<Store, sqlx::Error> {
        SqliteStore::open(path, group_commit).await.map(Store::Sqlite)
    }

    pub fn storage_stats(&self) -> Option<StorageStats> {
        match self {
            Store::Memory(_) | Store::Postgres(_) => None,
            Store::Sqlite(store) => Some(store.stats()),
        }
    }

    pub async fn account_count(&self) -> Result<i64, sqlx::Error> {
        dispatch!(self.account_count())
    }

    pub async fn account_created_at(&self, account: AccountId) -> Result<Option<i64>, sqlx::Error> {
        dispatch!(self.account_created_at(account))
    }

    pub async fn signup_settings(&self) -> Result<SignupSettings, sqlx::Error> {
        dispatch!(self.signup_settings())
    }

    pub async fn set_signup_settings(&self, settings: SignupSettings, now: i64) -> Result<(), sqlx::Error> {
        dispatch!(self.set_signup_settings(settings, now))
    }

    pub async fn terms_acceptance(&self, account: AccountId) -> Result<Option<TermsAcceptance>, sqlx::Error> {
        dispatch!(self.terms_acceptance(account))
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

    pub async fn enter_identity(&self, provider: LoginProvider, subject: &str, now: i64, default_max_accounts: u32, terms_version: &TermsVersion) -> Result<IdentityEntry, sqlx::Error> {
        dispatch!(self.enter_identity(provider, subject, now, default_max_accounts, terms_version))
    }

    pub async fn insert_session(&self, session: &str, account: AccountId, now: i64) -> Result<(), sqlx::Error> {
        dispatch!(self.insert_session(session, account, now))
    }

    pub async fn update_profile(&self, account: AccountId, profile: ProfileUpdate) -> Result<(), sqlx::Error> {
        dispatch!(self.update_profile(account, profile))
    }

    pub async fn touch_session(&self, session: &str, now: i64) -> Result<Option<SessionRecord>, sqlx::Error> {
        dispatch!(self.touch_session(session, now))
    }

    pub async fn bind_device_key(&self, session: &str, key: DevicePublicKey) -> Result<DeviceBind, sqlx::Error> {
        dispatch!(self.bind_device_key(session, key))
    }

    pub async fn register_device_key(&self, account: AccountId, key: DevicePublicKey, at_ms: i64) -> Result<(), sqlx::Error> {
        dispatch!(self.register_device_key(account, key, at_ms))
    }

    pub async fn device_key(&self, account: AccountId, fingerprint: DeviceKeyFingerprint) -> Result<Option<DevicePublicKey>, sqlx::Error> {
        dispatch!(self.device_key(account, fingerprint))
    }

    pub async fn put_lease(&self, account: AccountId, lease: StoredLease) -> Result<(), sqlx::Error> {
        dispatch!(self.put_lease(account, lease))
    }

    pub async fn vault_blob(&self, account: AccountId) -> Result<Option<VaultBlobView>, sqlx::Error> {
        dispatch!(self.vault_blob(account))
    }

    pub async fn put_vault_blob(&self, account: AccountId, read_version: u64, blob: VaultBlob, at_ms: i64) -> Result<VaultBlobWrite, sqlx::Error> {
        dispatch!(self.put_vault_blob(account, read_version, blob, at_ms))
    }

    pub async fn delete_vault_blob(&self, account: AccountId, read_version: u64) -> Result<VaultBlobWrite, sqlx::Error> {
        dispatch!(self.delete_vault_blob(account, read_version))
    }

    pub async fn vault_blob_rows(&self) -> Result<i64, sqlx::Error> {
        dispatch!(self.vault_blob_rows())
    }

    pub async fn lease(&self, account: AccountId) -> Result<Option<StoredLease>, sqlx::Error> {
        dispatch!(self.lease(account))
    }

    pub async fn leases(&self) -> Result<Vec<(AccountId, StoredLease)>, sqlx::Error> {
        dispatch!(self.leases())
    }

    pub async fn delete_lease(&self, account: AccountId) -> Result<bool, sqlx::Error> {
        dispatch!(self.delete_lease(account))
    }

    pub async fn record_accumulate_run(&self, account: AccountId, record: AccumulateRunRecord) -> Result<bool, sqlx::Error> {
        dispatch!(self.record_accumulate_run(account, record))
    }

    pub async fn accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<Option<AccumulateClaim>, sqlx::Error> {
        dispatch!(self.accumulate_claim(account, rule_id, run_date))
    }

    pub async fn claim_accumulate_run(&self, account: AccountId, rule_id: &str, run_date: &str, claim: AccumulateClaim, stale: Option<contract::accumulate::AccumulatePlan>, at_ms: i64) -> Result<ClaimOutcome, sqlx::Error> {
        dispatch!(self.claim_accumulate_run(account, rule_id, run_date, claim, stale, at_ms))
    }

    pub async fn release_app_accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        dispatch!(self.release_app_accumulate_claim(account, rule_id, run_date))
    }

    pub async fn accumulate_run_recorded(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        dispatch!(self.accumulate_run_recorded(account, rule_id, run_date))
    }

    pub async fn accumulate_runs(&self, account: AccountId, limit: usize) -> Result<Vec<AccumulateRunRecord>, sqlx::Error> {
        dispatch!(self.accumulate_runs(account, limit))
    }

    pub async fn documents_of_kind(&self, kind: DocumentKind) -> Result<Vec<(AccountId, StoredDocument)>, sqlx::Error> {
        dispatch!(self.documents_of_kind(kind))
    }

    pub async fn advance_mark(&self, session: &str, mark: SignatureMark, signed_at_ms: i64) -> Result<bool, sqlx::Error> {
        dispatch!(self.advance_mark(session, mark, signed_at_ms))
    }

    pub async fn revoke_session(&self, session: &str) -> Result<(), sqlx::Error> {
        dispatch!(self.revoke_session(session))
    }

    pub async fn delete_account(&self, account: AccountId) -> Result<(), sqlx::Error> {
        dispatch!(self.delete_account(account))
    }

    pub async fn assigned_cell(&self, account: AccountId) -> Result<Option<CellId>, sqlx::Error> {
        dispatch!(self.assigned_cell(account))
    }

    pub async fn assign_cell(&self, account: AccountId, plan: CellPlan) -> Result<CellSlot, sqlx::Error> {
        dispatch!(self.assign_cell(account, plan))
    }
}

impl Store {
    pub async fn document(&self, account: AccountId, kind: DocumentKind, id: &str) -> Result<Option<StoredDocument>, sqlx::Error> {
        dispatch!(self.document(account, kind, id))
    }

    pub async fn documents(&self, account: AccountId, kind: DocumentKind) -> Result<Vec<StoredDocument>, sqlx::Error> {
        dispatch!(self.documents(account, kind))
    }

    pub async fn mutate_document(&self, account: AccountId, kind: DocumentKind, id: &str, mutation: Mutation, now_ms: i64) -> Result<DocumentOutcome, sqlx::Error> {
        dispatch!(self.mutate_document(account, kind, id, mutation, now_ms))
    }

    pub async fn changes(&self, account: AccountId, after: i64, limit: usize) -> Result<DocumentChanges, sqlx::Error> {
        dispatch!(self.changes(account, after, limit))
    }

    pub async fn append_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
        dispatch!(self.append_audit(account, at_ms, device_key, event))
    }

    pub async fn claim_refusal_audit(&self, session: &str, now_ms: i64, window_ms: i64) -> Result<bool, sqlx::Error> {
        dispatch!(self.claim_refusal_audit(session, now_ms, window_ms))
    }

    pub async fn audit_page(&self, account: AccountId, after: i64, limit: usize) -> Result<AuditPage, sqlx::Error> {
        dispatch!(self.audit_page(account, after, limit))
    }

    pub async fn heatmap_catalog(&self) -> Result<HeatmapCatalog, sqlx::Error> {
        dispatch!(self.heatmap_catalog())
    }

    pub async fn publish_heatmap_catalog(&self, base_version: i64, themes: Vec<CatalogTheme>, note: Option<String>, publisher: CatalogPublisher, at_ms: i64) -> Result<CatalogPublishOutcome, sqlx::Error> {
        dispatch!(self.publish_heatmap_catalog(base_version, themes, note, publisher, at_ms))
    }

    pub async fn heatmap_catalog_versions(&self) -> Result<Vec<CatalogVersionRecord>, sqlx::Error> {
        dispatch!(self.heatmap_catalog_versions())
    }

    pub async fn ai_quota_key_of(&self, account: AccountId) -> Result<Option<AiQuotaKey>, sqlx::Error> {
        dispatch!(self.ai_quota_key_of(account))
    }

    pub async fn ai_set_limits(&self, key: AiQuotaKey, limits: AiLimitOverride, now_ms: i64) -> Result<(), sqlx::Error> {
        match self {
            Store::Memory(store) => {
                store.ai_set_limits(key, limits);
                Ok(())
            }
            Store::Postgres(store) => store.ai_set_limits(key, limits, now_ms).await,
            Store::Sqlite(store) => store.ai_set_limits(key, limits, now_ms).await,
        }
    }

    pub async fn ai_usage(&self, key: AiQuotaKey, now_ms: i64) -> Result<AiUsage, sqlx::Error> {
        dispatch!(self.ai_usage(key, now_ms))
    }

    pub async fn ai_reserve(&self, request: AiReserveRequest) -> Result<AiAdmission, sqlx::Error> {
        dispatch!(self.ai_reserve(request))
    }

    pub async fn ai_settle(&self, reservation: i64, spend: Spend, now_ms: i64) -> Result<bool, sqlx::Error> {
        match self {
            Store::Memory(store) => Ok(store.ai_settle(reservation, spend)),
            Store::Postgres(store) => store.ai_settle(reservation, spend, now_ms).await,
            Store::Sqlite(store) => store.ai_settle(reservation, spend, now_ms).await,
        }
    }

    pub async fn ai_budget(&self, now_ms: i64) -> Result<AiBudget, sqlx::Error> {
        dispatch!(self.ai_budget(now_ms))
    }

    pub async fn ai_budget_month(&self, now_ms: i64) -> Result<contract::ops::OpsAssistUsage, sqlx::Error> {
        dispatch!(self.ai_budget_month(now_ms))
    }

    pub async fn ai_claim_budget_alert(&self, now_ms: i64, alert_percent: i64, budget_micros: i64) -> Result<bool, sqlx::Error> {
        dispatch!(self.ai_claim_budget_alert(now_ms, alert_percent, budget_micros))
    }

    pub async fn ai_expire(&self, now_ms: i64) -> Result<u64, sqlx::Error> {
        dispatch!(self.ai_expire(now_ms))
    }

    pub async fn claim_key_owner(&self, request: KeyOwnerRequest, now_ms: i64) -> Result<KeyOwnerClaimOutcome, sqlx::Error> {
        dispatch!(self.claim_key_owner(request, now_ms))
    }

    pub async fn beat_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder, now_ms: i64) -> Result<KeyOwnerBeatOutcome, sqlx::Error> {
        dispatch!(self.beat_key_owner(account, broker, key_fingerprint, holder, now_ms))
    }

    pub async fn release_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder) -> Result<Option<KeyOwnerPlace>, sqlx::Error> {
        dispatch!(self.release_key_owner(account, broker, key_fingerprint, holder))
    }

    pub async fn key_owners(&self, account: AccountId) -> Result<Vec<KeyOwnerView>, sqlx::Error> {
        dispatch!(self.key_owners(account))
    }

    pub async fn key_owner_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        match self {
            Store::Memory(store) => Ok(i64::try_from(store.key_owner_rows_of(account)).unwrap_or(i64::MAX)),
            Store::Postgres(store) => store.key_owner_rows_of(account).await,
            Store::Sqlite(store) => store.key_owner_rows_of(account).await,
        }
    }

    pub async fn record_order_intent(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, intent: NewOrderIntent, at_ms: i64) -> Result<OrderIntentOutcome, sqlx::Error> {
        dispatch!(self.record_order_intent(account, device_key, intent, at_ms))
    }

    pub async fn record_order_result(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, result: OrderAuditResult, at_ms: i64) -> Result<OrderResultOutcome, sqlx::Error> {
        dispatch!(self.record_order_result(account, device_key, key, result, at_ms))
    }

    pub async fn mark_order_send_started(&self, account: AccountId, key: &IdempotencyKey, at_ms: i64) -> Result<OrderSendStartOutcome, sqlx::Error> {
        dispatch!(self.mark_order_send_started(account, key, at_ms))
    }

    pub async fn record_order_diagnostic(&self, account: AccountId, device_key: Option<DeviceKeyFingerprint>, key: &IdempotencyKey, diagnostic: OrderDiagnostic, at_ms: i64) -> Result<OrderDiagnosticOutcome, sqlx::Error> {
        dispatch!(self.record_order_diagnostic(account, device_key, key, diagnostic, at_ms))
    }

    pub async fn order_ledger(&self, account: AccountId, asked: &[IdempotencyKey], now_ms: i64) -> Result<OrderLedgerRead, sqlx::Error> {
        dispatch!(self.order_ledger(account, asked, now_ms))
    }

    pub async fn record_gateway_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
        dispatch!(self.record_gateway_audit(account, at_ms, device_key, event))
    }

    pub async fn gateway_drain(&self, since_ms: i64, unresolved_since_ms: i64) -> Result<GatewayDrain, sqlx::Error> {
        dispatch!(self.gateway_drain(since_ms, unresolved_since_ms))
    }

    pub async fn open_order_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        match self {
            Store::Memory(store) => Ok(i64::try_from(store.open_order_rows_of(account)).unwrap_or(i64::MAX)),
            Store::Postgres(store) => store.open_order_rows_of(account).await,
            Store::Sqlite(store) => store.open_order_rows_of(account).await,
        }
    }

    pub async fn order_rows_of(&self, account: AccountId) -> Result<i64, sqlx::Error> {
        match self {
            Store::Memory(store) => Ok(i64::try_from(store.order_rows_of(account)).unwrap_or(i64::MAX)),
            Store::Postgres(store) => store.order_rows_of(account).await,
            Store::Sqlite(store) => store.order_rows_of(account).await,
        }
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<ChangeSignal> {
        match self {
            Store::Memory(store) => store.subscribe_changes(),
            Store::Postgres(store) => store.subscribe_changes(),
            Store::Sqlite(store) => store.subscribe_changes(),
        }
    }
}
