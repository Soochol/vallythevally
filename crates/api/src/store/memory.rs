use super::ai::AiQuotaKey;
use super::ai_memory::AiTables;
use super::key_owner::KeyOwnerTable;
use super::order_intents::OrderTable;
use super::{AccountProfile, AccumulateClaim, CatalogPublishOutcome, CatalogPublisher, CatalogVersionRecord, ClaimOrigin, ClaimOutcome, IdentityEntry, ProfileUpdate, SignatureMark, SignupGate, SignupSettings, StoredLease, TermsAcceptance, TermsVersion, VaultBlobWrite, audit_page_of, catalog_audit_event, catalog_diff_counts, AccountChange, AccountSlot, ChangeSignal, CHANGE_CHANNEL_CAPACITY, CellSlot, DocumentOutcome, KIND_FULL, page, resync_page, stored, DeviceBind, NewPendingLogin, PENDING_LOGIN_SECONDS, PendingLogin, PendingLoginSlot, SESSION_TOUCH_SECONDS, SessionRecord, least_loaded_cell, session_expired};
use crate::config::CellPlan;
use crate::documents::{Decision, DocumentRow, Mutation, decide, recreated_above};
use crate::secrets::{Secret, random_bytes, sha256};
use contract::accumulate::AccumulateRunRecord;
use contract::audit::{AuditEntry, AuditEvent, AuditHash, AuditPage, AuditRecord};
use contract::device::{DeviceKeyFingerprint, DevicePublicKey};
use contract::documents::{ACCOUNT_DOCUMENT_BYTES, MAX_ACCOUNT_DOCUMENTS, DocumentChange, DocumentChanges, DocumentKind, StoredDocument};
use contract::heatmap_catalog::{CatalogTheme, HeatmapCatalog};
use contract::session::LoginProvider;
use contract::ticket::{AccountId, CellId};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::broadcast;

struct PendingRow {
    provider: LoginProvider,
    browser_hash: Vec<u8>,
    nonce: String,
    idp_code_verifier: Option<String>,
    expires_at: i64,
}

struct AccountRow {
    provider: LoginProvider,
    ai_quota_key: AiQuotaKey,
    document_seq: i64,
    document_bytes: usize,
    document_count: usize,
    purged_through_seq: i64,
    profile: AccountProfile,
    created_at: i64,
    terms: Option<TermsAcceptance>,
}

struct DocumentRecord {
    row: DocumentRow,
    seq: i64,
    updated_at_ms: i64,
}

struct SessionRow {
    account: AccountId,
    created_at: i64,
    last_used_at: i64,
    device_key: Option<DevicePublicKey>,
    last_ticket_signed_at_ms: i64,
    last_vault_signed_at_ms: i64,
    last_refusal_audit_ms: i64,
}

struct CatalogRow {
    catalog: HeatmapCatalog,
    updated_by: Option<AccountId>,
}

type DocumentKey = (AccountId, DocumentKind, String);

#[derive(Default)]
struct Tables {
    pending: HashMap<String, PendingRow>,
    identities: HashMap<(LoginProvider, String), AccountId>,
    accounts: HashMap<AccountId, AccountRow>,
    sessions: HashMap<Vec<u8>, SessionRow>,
    cells: HashMap<AccountId, CellId>,
    documents: HashMap<DocumentKey, DocumentRecord>,
    audit: HashMap<AccountId, Vec<AuditRecord>>,
    device_keys: HashMap<(AccountId, DeviceKeyFingerprint), DevicePublicKey>,
    leases: HashMap<AccountId, StoredLease>,
    vault_blobs: HashMap<AccountId, contract::vault_blob::VaultBlobView>,
    runs: HashMap<(AccountId, String, String), AccumulateRunRecord>,
    claims: HashMap<(AccountId, String, String), AccumulateClaim>,
    heatmap_catalog: Option<CatalogRow>,
    heatmap_catalog_versions: Vec<CatalogVersionRecord>,
    signup: SignupSettings,
}

#[derive(Clone)]
pub struct MemoryStore {
    tables: Arc<Mutex<Tables>>,
    ai: Arc<Mutex<AiTables>>,
    key_owners: Arc<Mutex<KeyOwnerTable>>,
    orders: Arc<Mutex<OrderTable>>,
    changes: broadcast::Sender<ChangeSignal>,
}

impl Default for MemoryStore {
    fn default() -> Self {
        MemoryStore { tables: Arc::default(), ai: Arc::default(), key_owners: Arc::default(), orders: Arc::default(), changes: broadcast::channel(CHANGE_CHANNEL_CAPACITY).0 }
    }
}

impl MemoryStore {
    fn tables(&self) -> MutexGuard<'_, Tables> {
        self.tables.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn key_owner_rows(&self) -> MutexGuard<'_, KeyOwnerTable> {
        self.key_owners.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn order_rows(&self) -> MutexGuard<'_, OrderTable> {
        self.orders.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn ai(&self) -> MutexGuard<'_, AiTables> {
        self.ai.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn ai_quota_key_of(&self, account: AccountId) -> Option<AiQuotaKey> {
        self.tables().accounts.get(&account).map(|row| row.ai_quota_key)
    }

    pub fn purge_expired(&self, now: i64) {
        let mut tables = self.tables();
        tables.pending.retain(|_, row| row.expires_at > now);
        tables.sessions.retain(|_, row| !session_expired(now, row.created_at, row.last_used_at));
    }

    pub fn insert_pending_login(&self, pending: NewPendingLogin<'_>, now: i64, limit: u32) -> PendingLoginSlot {
        let mut tables = self.tables();
        let live = tables.pending.values().filter(|row| row.expires_at > now).count();
        if live >= limit as usize || tables.pending.contains_key(pending.idp_state) {
            return PendingLoginSlot::Full;
        }
        tables.pending.insert(
            pending.idp_state.to_owned(),
            PendingRow {
                provider: pending.provider,
                browser_hash: sha256(pending.browser_secret),
                nonce: pending.nonce.to_owned(),
                idp_code_verifier: pending.idp_code_verifier.map(str::to_owned),
                expires_at: now + PENDING_LOGIN_SECONDS,
            },
        );
        PendingLoginSlot::Granted
    }

    pub fn take_pending_login(&self, provider: LoginProvider, idp_state: &str, browser_secret: &str, now: i64) -> Option<PendingLogin> {
        let mut tables = self.tables();
        let row = tables.pending.get(idp_state)?;
        if row.provider != provider || row.browser_hash != sha256(browser_secret) || row.expires_at <= now {
            return None;
        }
        let row = tables.pending.remove(idp_state)?;
        Some(PendingLogin { nonce: row.nonce, idp_code_verifier: row.idp_code_verifier.map(Secret::new) })
    }

    pub fn account_count(&self) -> i64 {
        i64::try_from(self.tables().accounts.len()).unwrap_or(i64::MAX)
    }

    pub fn account_created_at(&self, account: AccountId) -> Option<i64> {
        self.tables().accounts.get(&account).map(|row| row.created_at)
    }

    pub fn signup_settings(&self) -> SignupSettings {
        self.tables().signup
    }

    pub fn set_signup_settings(&self, settings: SignupSettings, _now: i64) {
        self.tables().signup = settings;
    }

    pub fn record_terms_acceptance(&self, account: AccountId, version: &TermsVersion, now: i64) -> bool {
        match self.tables().accounts.get_mut(&account) {
            Some(row) if row.terms.is_none() => {
                row.terms = Some(TermsAcceptance { version: version.clone(), accepted_at: now });
                true
            }
            _ => false,
        }
    }

    pub fn terms_acceptance(&self, account: AccountId) -> Option<TermsAcceptance> {
        self.tables().accounts.get(&account).and_then(|row| row.terms.clone())
    }

    pub fn account_for_identity(&self, provider: LoginProvider, subject: &str, now: i64, max_accounts: u32) -> AccountSlot {
        let mut tables = self.tables();
        let key = (provider, subject.to_owned());
        if let Some(account) = tables.identities.get(&key) {
            return AccountSlot::Existing(*account);
        }
        if tables.accounts.len() >= max_accounts as usize {
            return AccountSlot::Full;
        }
        let account = AccountId::from_bytes(random_bytes());
        tables.accounts.insert(account, AccountRow { provider, ai_quota_key: AiQuotaKey::derive(provider, subject), document_seq: 0, document_bytes: 0, document_count: 0, purged_through_seq: 0, profile: AccountProfile::default(), created_at: now, terms: None });
        tables.identities.insert(key, account);
        AccountSlot::Created(account)
    }

    pub fn enter_identity(&self, provider: LoginProvider, subject: &str, now: i64, default_max_accounts: u32, terms_version: &TermsVersion) -> IdentityEntry {
        let mut tables = self.tables();
        let key = (provider, subject.to_owned());
        if let Some(account) = tables.identities.get(&key) {
            return IdentityEntry::Existing(*account);
        }
        if tables.signup.gate == SignupGate::Paused {
            return IdentityEntry::Paused;
        }
        let max_accounts = tables.signup.max_accounts.unwrap_or(default_max_accounts);
        if tables.accounts.len() >= max_accounts as usize {
            return IdentityEntry::Full;
        }
        let account = AccountId::from_bytes(random_bytes());
        tables.accounts.insert(account, AccountRow { provider, ai_quota_key: AiQuotaKey::derive(provider, subject), document_seq: 0, document_bytes: 0, document_count: 0, purged_through_seq: 0, profile: AccountProfile::default(), created_at: now, terms: Some(TermsAcceptance { version: terms_version.clone(), accepted_at: now }) });
        tables.identities.insert(key, account);
        IdentityEntry::Created(account)
    }

    pub fn update_profile(&self, account: AccountId, profile: ProfileUpdate) {
        if let Some(row) = self.tables().accounts.get_mut(&account) {
            profile.apply(&mut row.profile);
        }
    }

    pub fn insert_session(&self, session: &str, account: AccountId, now: i64) {
        let row = SessionRow { account, created_at: now, last_used_at: now, device_key: None, last_ticket_signed_at_ms: i64::MIN, last_vault_signed_at_ms: i64::MIN, last_refusal_audit_ms: i64::MIN };
        self.tables().sessions.insert(sha256(session), row);
    }

    pub fn touch_session(&self, session: &str, now: i64) -> Option<SessionRecord> {
        let mut tables = self.tables();
        let hash = sha256(session);
        let row = tables.sessions.get(&hash)?;
        if session_expired(now, row.created_at, row.last_used_at) {
            tables.sessions.remove(&hash);
            return None;
        }
        let account = tables.accounts.get(&row.account)?;
        let (provider, profile) = (account.provider, account.profile.clone());
        let row = tables.sessions.get_mut(&hash)?;
        if now - row.last_used_at > SESSION_TOUCH_SECONDS {
            row.last_used_at = now;
        }
        Some(SessionRecord { account: row.account, provider, created_at: row.created_at, device_key: row.device_key, profile })
    }

    pub fn bind_device_key(&self, session: &str, key: DevicePublicKey) -> DeviceBind {
        let mut tables = self.tables();
        let Some(row) = tables.sessions.get_mut(&sha256(session)) else { return DeviceBind::NoSession };
        match row.device_key {
            None => {
                row.device_key = Some(key);
                DeviceBind::Bound
            }
            Some(bound) if bound == key => DeviceBind::AlreadyBound,
            Some(_) => DeviceBind::OtherKeyBound,
        }
    }

    pub fn register_device_key(&self, account: AccountId, key: DevicePublicKey, _at_ms: i64) {
        let mut tables = self.tables();
        if tables.accounts.contains_key(&account) {
            tables.device_keys.entry((account, key.fingerprint())).or_insert(key);
        }
    }

    pub fn device_key(&self, account: AccountId, fingerprint: DeviceKeyFingerprint) -> Option<DevicePublicKey> {
        self.tables().device_keys.get(&(account, fingerprint)).copied()
    }

    pub fn put_lease(&self, account: AccountId, lease: StoredLease) {
        let mut tables = self.tables();
        if tables.accounts.contains_key(&account) {
            tables.leases.insert(account, lease);
        }
    }

    pub fn vault_blob(&self, account: AccountId) -> Option<contract::vault_blob::VaultBlobView> {
        self.tables().vault_blobs.get(&account).cloned()
    }

    pub fn put_vault_blob(&self, account: AccountId, read_version: u64, blob: contract::vault_blob::VaultBlob, at_ms: i64) -> VaultBlobWrite {
        let mut tables = self.tables();
        let current = tables.vault_blobs.get(&account).cloned();
        if !tables.accounts.contains_key(&account) || current.as_ref().map_or(0, |view| view.blob.version) != read_version {
            return VaultBlobWrite::Conflict(current);
        }
        tables.vault_blobs.insert(account, contract::vault_blob::VaultBlobView { blob, updated_at_ms: at_ms });
        VaultBlobWrite::Written
    }

    pub fn delete_vault_blob(&self, account: AccountId, read_version: u64) -> VaultBlobWrite {
        let mut tables = self.tables();
        let current = tables.vault_blobs.get(&account).cloned();
        match current {
            Some(view) if view.blob.version == read_version => {
                tables.vault_blobs.remove(&account);
                VaultBlobWrite::Written
            }
            other => VaultBlobWrite::Conflict(other),
        }
    }

    pub fn vault_blob_rows(&self) -> i64 {
        i64::try_from(self.tables().vault_blobs.len()).unwrap_or(i64::MAX)
    }

    pub fn lease(&self, account: AccountId) -> Option<StoredLease> {
        self.tables().leases.get(&account).cloned()
    }

    pub fn leases(&self) -> Vec<(AccountId, StoredLease)> {
        self.tables().leases.iter().map(|(account, lease)| (*account, lease.clone())).collect()
    }

    pub fn delete_lease(&self, account: AccountId) -> bool {
        self.tables().leases.remove(&account).is_some()
    }

    pub fn record_accumulate_run(&self, account: AccountId, record: AccumulateRunRecord) -> bool {
        let mut tables = self.tables();
        if !tables.accounts.contains_key(&account) {
            return false;
        }
        let key = (account, record.rule_id.as_str().to_owned(), record.run_date.clone());
        if tables.runs.contains_key(&key) {
            return false;
        }
        tables.runs.insert(key, record);
        true
    }

    pub fn accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Option<AccumulateClaim> {
        self.tables().claims.get(&(account, rule_id.to_owned(), run_date.to_owned())).copied()
    }

    pub fn claim_accumulate_run(&self, account: AccountId, rule_id: &str, run_date: &str, claim: AccumulateClaim, stale: Option<contract::accumulate::AccumulatePlan>, _at_ms: i64) -> ClaimOutcome {
        let mut tables = self.tables();
        let key = (account, rule_id.to_owned(), run_date.to_owned());
        if let Some(existing) = tables.claims.get_mut(&key) {
            match claim.origin {
                ClaimOrigin::App => return ClaimOutcome::OwnedByOther(*existing),
                ClaimOrigin::Server => {
                    if existing.origin != ClaimOrigin::Server {
                        return ClaimOutcome::OwnedByOther(*existing);
                    }
                    if stale.is_some_and(|stale| existing.plan == stale) {
                        existing.plan = claim.plan;
                    }
                    return ClaimOutcome::Claimed(existing.plan);
                }
            }
        }
        tables.claims.insert(key, claim);
        ClaimOutcome::Claimed(claim.plan)
    }

    pub fn release_app_accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> bool {
        let mut tables = self.tables();
        let key = (account, rule_id.to_owned(), run_date.to_owned());
        if tables.runs.contains_key(&key) {
            return false;
        }
        if tables.claims.get(&key).is_some_and(|claim| claim.origin == ClaimOrigin::App) {
            tables.claims.remove(&key);
            return true;
        }
        false
    }

    pub fn accumulate_run_recorded(&self, account: AccountId, rule_id: &str, run_date: &str) -> bool {
        self.tables().runs.contains_key(&(account, rule_id.to_owned(), run_date.to_owned()))
    }

    pub fn accumulate_runs(&self, account: AccountId, limit: usize) -> Vec<AccumulateRunRecord> {
        let tables = self.tables();
        let mut runs: Vec<AccumulateRunRecord> = tables.runs.iter().filter(|((owner, _, _), _)| *owner == account).map(|(_, record)| record.clone()).collect();
        runs.sort_by(|a, b| b.at_ms.cmp(&a.at_ms).then_with(|| b.rule_id.as_str().cmp(a.rule_id.as_str())));
        runs.truncate(limit);
        runs
    }

    pub fn documents_of_kind(&self, kind: DocumentKind) -> Vec<(AccountId, StoredDocument)> {
        let tables = self.tables();
        let mut documents: Vec<(AccountId, StoredDocument)> = tables
            .documents
            .iter()
            .filter(|((_, owner_kind, _), record)| *owner_kind == kind && !record.row.deleted)
            .map(|((owner, _, id), record)| (*owner, stored(kind, id, &record.row, record.updated_at_ms)))
            .collect();
        documents.sort_by(|a, b| (a.0.as_bytes(), &a.1.id).cmp(&(b.0.as_bytes(), &b.1.id)));
        documents
    }

    pub fn advance_mark(&self, session: &str, mark: SignatureMark, signed_at_ms: i64) -> bool {
        let mut tables = self.tables();
        let Some(row) = tables.sessions.get_mut(&sha256(session)) else { return false };
        let last = match mark {
            SignatureMark::Ticket => &mut row.last_ticket_signed_at_ms,
            SignatureMark::Vault => &mut row.last_vault_signed_at_ms,
        };
        if *last >= signed_at_ms {
            return false;
        }
        *last = signed_at_ms;
        true
    }

    pub fn revoke_session(&self, session: &str) {
        self.tables().sessions.remove(&sha256(session));
    }

    pub fn delete_account(&self, account: AccountId) {
        self.key_owner_rows().forget_account(account);
        self.order_rows().forget_account(account);
        let mut tables = self.tables();
        tables.accounts.remove(&account);
        tables.identities.retain(|_, owner| *owner != account);
        tables.sessions.retain(|_, row| row.account != account);
        tables.cells.remove(&account);
        tables.documents.retain(|(owner, _, _), _| *owner != account);
        tables.audit.remove(&account);
        tables.device_keys.retain(|(owner, _), _| *owner != account);
        tables.leases.remove(&account);
        tables.vault_blobs.remove(&account);
        tables.runs.retain(|(owner, _, _), _| *owner != account);
        tables.claims.retain(|(owner, _, _), _| *owner != account);
        if let Some(catalog) = tables.heatmap_catalog.as_mut()
            && catalog.updated_by == Some(account)
        {
            catalog.updated_by = None;
        }
        for row in &mut tables.heatmap_catalog_versions {
            if row.published_by == Some(account) {
                row.published_by = None;
            }
        }
    }

    pub fn assigned_cell(&self, account: AccountId) -> Option<CellId> {
        self.tables().cells.get(&account).copied()
    }

    pub fn assign_cell(&self, account: AccountId, plan: CellPlan) -> CellSlot {
        let mut tables = self.tables();
        if let Some(cell) = tables.cells.get(&account).filter(|cell| cell.0 < plan.cells()) {
            return CellSlot::Assigned(*cell);
        }
        let load = |cell: CellId| tables.cells.iter().filter(|(owner, assigned)| **owner != account && **assigned == cell).count() as u32;
        let Some(cell) = least_loaded_cell(plan, load) else { return CellSlot::Full };
        tables.cells.insert(account, cell);
        CellSlot::Assigned(cell)
    }

    pub fn document(&self, account: AccountId, kind: DocumentKind, id: &str) -> Option<StoredDocument> {
        let tables = self.tables();
        let record = tables.documents.get(&(account, kind, id.to_owned()))?;
        Some(stored(kind, id, &record.row, record.updated_at_ms))
    }

    pub fn documents(&self, account: AccountId, kind: DocumentKind) -> Vec<StoredDocument> {
        let tables = self.tables();
        let mut documents: Vec<StoredDocument> = tables
            .documents
            .iter()
            .filter(|((owner, owner_kind, _), record)| *owner == account && *owner_kind == kind && !record.row.deleted)
            .map(|((_, _, id), record)| stored(kind, id, &record.row, record.updated_at_ms))
            .collect();
        documents.sort_by(|a, b| a.id.cmp(&b.id));
        documents
    }

    pub fn mutate_document(&self, account: AccountId, kind: DocumentKind, id: &str, mutation: Mutation, now_ms: i64) -> DocumentOutcome {
        let mut tables = self.tables();
        let key = (account, kind, id.to_owned());
        let current = tables.documents.get(&key);
        let row = match decide(kind, current.map(|record| &record.row), mutation) {
            Decision::Write(row) => row,
            Decision::Conflict if current.is_none() => return DocumentOutcome::Gone,
            Decision::Conflict => return DocumentOutcome::Conflict(current.map(|record| stored(kind, id, &record.row, record.updated_at_ms))),
            Decision::NotFound => return DocumentOutcome::NotFound,
            Decision::Invalid(reason) => return DocumentOutcome::Invalid(reason),
        };
        let old_size = current.map_or(0, |record| record.row.size);
        let is_new = current.is_none();
        let becomes_live = !row.deleted && current.is_none_or(|record| record.row.deleted);
        if let Some(cap) = kind.max_live_documents().filter(|_| becomes_live) {
            let live = tables.documents.iter().filter(|((owner, owner_kind, _), record)| *owner == account && *owner_kind == kind && !record.row.deleted).count();
            if live >= cap {
                return DocumentOutcome::Invalid(KIND_FULL);
            }
        }
        let Some(owner) = tables.accounts.get(&account) else { return DocumentOutcome::NotFound };
        let mut bytes = owner.document_bytes - old_size + row.size;
        let mut count = owner.document_count + usize::from(is_new);
        let mut purge: Vec<(DocumentKey, usize, i64)> = Vec::new();
        if is_new && count > MAX_ACCOUNT_DOCUMENTS {
            let mut tombstones: Vec<(i64, DocumentKey, usize)> =
                tables.documents.iter().filter(|((owner, _, _), record)| *owner == account && record.row.deleted).map(|(key, record)| (record.seq, key.clone(), record.row.size)).collect();
            tombstones.sort_by_key(|(seq, _, _)| *seq);
            purge = tombstones.into_iter().take(count - MAX_ACCOUNT_DOCUMENTS).map(|(seq, key, size)| (key, size, seq)).collect();
            count -= purge.len();
            bytes = bytes.saturating_sub(purge.iter().map(|(_, size, _)| size).sum());
        }
        if bytes > ACCOUNT_DOCUMENT_BYTES || count > MAX_ACCOUNT_DOCUMENTS {
            return DocumentOutcome::AccountFull;
        }
        for (key, _, _) in &purge {
            tables.documents.remove(key);
        }
        let purged_through = purge.iter().map(|(_, _, seq)| *seq).max();
        let owner = tables.accounts.get_mut(&account).expect("앞에서 확인한 계정");
        owner.purged_through_seq = owner.purged_through_seq.max(purged_through.unwrap_or(0));
        let row = if is_new { recreated_above(row, owner.purged_through_seq) } else { row };
        owner.document_bytes = bytes;
        owner.document_count = count;
        owner.document_seq += 1;
        let seq = owner.document_seq;
        let written = stored(kind, id, &row, now_ms);
        let change = DocumentChange { seq, kind, id: id.to_owned(), version: row.version, deleted: row.deleted };
        tables.documents.insert(key, DocumentRecord { row, seq, updated_at_ms: now_ms });
        let _ = self.changes.send(ChangeSignal::Change(AccountChange { account, change }));
        DocumentOutcome::Written(written)
    }

    pub fn changes(&self, account: AccountId, after: i64, limit: usize) -> DocumentChanges {
        let tables = self.tables();
        if let Some(owner) = tables.accounts.get(&account).filter(|owner| after < owner.purged_through_seq) {
            return resync_page(owner.document_seq);
        }
        let mut changes: Vec<DocumentChange> = tables
            .documents
            .iter()
            .filter(|((owner, _, _), record)| *owner == account && record.seq > after)
            .map(|((_, kind, id), record)| DocumentChange { seq: record.seq, kind: *kind, id: id.clone(), version: record.row.version, deleted: record.row.deleted })
            .collect();
        changes.sort_by_key(|change| change.seq);
        changes.truncate(limit + 1);
        let head = tables.accounts.get(&account).map_or(0, |owner| owner.document_seq);
        page(changes, after, limit, head)
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<ChangeSignal> {
        self.changes.subscribe()
    }

    pub fn append_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) {
        let mut tables = self.tables();
        append_audit_row(&mut tables, account, at_ms, device_key, event);
    }

    pub fn heatmap_catalog(&self) -> HeatmapCatalog {
        self.tables().heatmap_catalog.as_ref().map_or_else(HeatmapCatalog::empty, |row| row.catalog.clone())
    }

    pub fn publish_heatmap_catalog(&self, base_version: i64, themes: Vec<CatalogTheme>, note: Option<String>, publisher: CatalogPublisher, at_ms: i64) -> CatalogPublishOutcome {
        let mut tables = self.tables();
        let current = tables.heatmap_catalog.as_ref().map_or_else(HeatmapCatalog::empty, |row| row.catalog.clone());
        if current.version != base_version {
            return CatalogPublishOutcome::Conflict(current);
        }
        let next_version = current.version + 1;
        let diff = catalog_diff_counts(&current.themes, &themes);
        let published = HeatmapCatalog { version: next_version, updated_at_ms: at_ms, themes: themes.clone() };
        tables.heatmap_catalog = Some(CatalogRow { catalog: published.clone(), updated_by: publisher.account() });
        tables.heatmap_catalog_versions.push(CatalogVersionRecord {
            version: next_version,
            themes: themes.clone(),
            published_at_ms: at_ms,
            published_by: publisher.account(),
            via: publisher.via(),
            note,
            added: i32::from(diff.added),
            removed: i32::from(diff.removed),
            changed: i32::from(diff.changed),
        });
        if let CatalogPublisher::Session { account, device_key } = publisher {
            append_audit_row(&mut tables, account, at_ms, device_key, catalog_audit_event(next_version, &themes, diff));
        }
        CatalogPublishOutcome::Published(published)
    }

    pub fn heatmap_catalog_versions(&self) -> Vec<CatalogVersionRecord> {
        self.tables().heatmap_catalog_versions.clone()
    }

    pub fn audit_page(&self, account: AccountId, after: i64, limit: usize) -> AuditPage {
        let tables = self.tables();
        let log = tables.audit.get(&account).map_or(&[][..], Vec::as_slice);
        let records = log.iter().filter(|record| record.seq > after).take(limit + 1).cloned().collect();
        let (head_seq, head_hash) = log.last().map_or((0, AuditHash::GENESIS), |last| (last.seq, last.hash));
        audit_page_of(records, after, limit, head_seq, head_hash)
    }

    pub(super) fn gateway_audit_since(&self, since_ms: i64) -> (u64, Option<i64>) {
        let tables = self.tables();
        let mut events = 0;
        let mut last: Option<i64> = None;
        for record in tables.audit.values().flatten() {
            let Ok(entry) = record.entry() else { continue };
            if entry.at_ms >= since_ms && super::gateway_drain::is_gateway_event(&entry.event) {
                events += 1;
                last = last.max(Some(entry.at_ms));
            }
        }
        (events, last)
    }

    pub fn claim_refusal_audit(&self, session: &str, now_ms: i64, window_ms: i64) -> bool {
        let mut tables = self.tables();
        match tables.sessions.get_mut(&sha256(session)) {
            Some(row) if row.last_refusal_audit_ms <= now_ms.saturating_sub(window_ms) => {
                row.last_refusal_audit_ms = now_ms;
                true
            }
            _ => false,
        }
    }
}

fn append_audit_row(tables: &mut Tables, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) {
    if !tables.accounts.contains_key(&account) {
        return;
    }
    let log = tables.audit.entry(account).or_default();
    let (prev, seq) = log.last().map_or((AuditHash::GENESIS, 1), |last| (last.hash, last.seq + 1));
    log.push(AuditRecord::seal(prev, &AuditEntry { seq, at_ms, device_key, event }));
}
