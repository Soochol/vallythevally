CREATE TABLE accounts (
    id BLOB PRIMARY KEY NOT NULL CHECK (length(id) = 16),
    provider TEXT NOT NULL CHECK (provider IN ('google', 'naver')),
    created_at INTEGER NOT NULL,
    document_seq INTEGER NOT NULL DEFAULT 0,
    document_bytes INTEGER NOT NULL DEFAULT 0,
    document_count INTEGER NOT NULL DEFAULT 0,
    purged_through_seq INTEGER NOT NULL DEFAULT 0,
    audit_seq INTEGER NOT NULL DEFAULT 0,
    audit_head BLOB NOT NULL DEFAULT x'0000000000000000000000000000000000000000000000000000000000000000',
    ai_quota_key BLOB NOT NULL CHECK (length(ai_quota_key) = 32),
    nickname TEXT CHECK (nickname IS NULL OR length(nickname) BETWEEN 1 AND 100),
    email TEXT CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
    order_version INTEGER NOT NULL DEFAULT 0,
    terms_version TEXT CHECK (terms_version IS NULL OR length(terms_version) BETWEEN 1 AND 64),
    terms_accepted_at INTEGER,
    CHECK ((terms_version IS NULL) = (terms_accepted_at IS NULL))
) STRICT;

CREATE INDEX accounts_ai_quota_key ON accounts(ai_quota_key);

CREATE TABLE identities (
    provider TEXT NOT NULL CHECK (provider IN ('google', 'naver')),
    subject TEXT NOT NULL,
    account_id BLOB NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (provider, subject)
) STRICT;

CREATE TABLE pending_logins (
    idp_state TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL,
    browser_hash BLOB NOT NULL,
    nonce TEXT NOT NULL,
    idp_code_verifier TEXT,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX pending_logins_expiry ON pending_logins(expires_at);

CREATE TABLE sessions (
    token_hash BLOB PRIMARY KEY NOT NULL,
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    device_key BLOB CHECK (device_key IS NULL OR length(device_key) = 65),
    last_ticket_signed_at_ms INTEGER NOT NULL DEFAULT -9223372036854775808,
    last_vault_signed_at_ms INTEGER NOT NULL DEFAULT -9223372036854775808,
    last_refusal_audit_ms INTEGER NOT NULL DEFAULT -9223372036854775808
) STRICT;

CREATE INDEX sessions_account ON sessions(account_id);

CREATE TABLE account_cells (
    account_id BLOB PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    cell INTEGER NOT NULL CHECK (cell >= 0 AND cell < 65536)
) STRICT;

CREATE INDEX account_cells_cell ON account_cells(cell);

CREATE TABLE document_kinds (
    kind TEXT PRIMARY KEY NOT NULL
) STRICT;

INSERT INTO document_kinds (kind) VALUES
    ('watchlists'), ('screens'), ('layouts'), ('drawings'), ('settings'),
    ('heatmap_themes'), ('accumulate_rules'), ('similar_patterns'), ('strategies');

CREATE TABLE documents (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL REFERENCES document_kinds(kind),
    id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    body TEXT,
    size INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (account_id, kind, id),
    CHECK ((deleted AND body IS NULL AND size = 0) OR (NOT deleted AND body IS NOT NULL))
) STRICT;

CREATE INDEX documents_changes ON documents(account_id, seq);

CREATE TABLE account_closures (
    account_id BLOB PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE audit_log (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK (seq > 0),
    prev_hash BLOB NOT NULL CHECK (length(prev_hash) = 32),
    hash BLOB NOT NULL CHECK (length(hash) = 32),
    entry TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    PRIMARY KEY (account_id, seq)
) STRICT;

CREATE INDEX audit_log_gateway_at ON audit_log(at_ms)
    WHERE event_type IN ('broker_connected', 'broker_disconnected', 'order_intent');

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
    SELECT RAISE(ABORT, 'audit_log는 덧붙이기만 한다');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
    AND NOT EXISTS (SELECT 1 FROM account_closures WHERE account_id = OLD.account_id)
BEGIN
    SELECT RAISE(ABORT, 'audit_log는 계정이 남아 있는 동안 지우지 않는다');
END;

CREATE TABLE device_keys (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    fingerprint BLOB NOT NULL,
    public_key BLOB NOT NULL,
    registered_at_ms INTEGER NOT NULL,
    PRIMARY KEY (account_id, fingerprint)
) STRICT;

CREATE TABLE accumulate_leases (
    account_id BLOB PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device_key BLOB NOT NULL,
    envelope TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    granted_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE accumulate_runs (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    run_date TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    reply TEXT NOT NULL,
    PRIMARY KEY (account_id, rule_id, run_date)
) STRICT;

CREATE INDEX accumulate_runs_recent ON accumulate_runs(account_id, at_ms DESC);

CREATE TABLE accumulate_claims (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    run_date TEXT NOT NULL,
    plan TEXT NOT NULL,
    claimed_at_ms INTEGER NOT NULL,
    PRIMARY KEY (account_id, rule_id, run_date)
) STRICT;

CREATE TABLE vault_blobs (
    account_id BLOB PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    blob TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE heatmap_catalog (
    singleton INTEGER PRIMARY KEY NOT NULL DEFAULT 1 CHECK (singleton = 1),
    version INTEGER NOT NULL CHECK (version > 0),
    body TEXT NOT NULL,
    size INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    updated_by BLOB REFERENCES accounts(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE heatmap_catalog_versions (
    version INTEGER PRIMARY KEY NOT NULL CHECK (version > 0),
    body TEXT NOT NULL,
    published_at_ms INTEGER NOT NULL,
    published_by BLOB REFERENCES accounts(id) ON DELETE SET NULL,
    via TEXT NOT NULL CHECK (via IN ('session', 'cli')),
    note TEXT,
    added INTEGER NOT NULL,
    removed INTEGER NOT NULL,
    changed INTEGER NOT NULL
) STRICT;

CREATE INDEX heatmap_catalog_versions_publisher ON heatmap_catalog_versions(published_by) WHERE published_by IS NOT NULL;

CREATE TRIGGER heatmap_catalog_versions_no_update BEFORE UPDATE ON heatmap_catalog_versions
WHEN NOT (
    OLD.published_by IS NOT NULL
    AND NEW.published_by IS NULL
    AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = OLD.published_by)
    AND NEW.version IS OLD.version
    AND NEW.body IS OLD.body
    AND NEW.published_at_ms IS OLD.published_at_ms
    AND NEW.via IS OLD.via
    AND NEW.note IS OLD.note
    AND NEW.added IS OLD.added
    AND NEW.removed IS OLD.removed
    AND NEW.changed IS OLD.changed
)
BEGIN
    SELECT RAISE(ABORT, 'heatmap_catalog_versions는 덧붙이기만 한다');
END;

CREATE TRIGGER heatmap_catalog_versions_no_delete BEFORE DELETE ON heatmap_catalog_versions
BEGIN
    SELECT RAISE(ABORT, 'heatmap_catalog_versions는 덧붙이기만 한다');
END;

CREATE TABLE ai_usage_days (
    quota_key BLOB NOT NULL CHECK (length(quota_key) = 32),
    day INTEGER NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_micros INTEGER NOT NULL DEFAULT 0,
    held_calls INTEGER NOT NULL DEFAULT 0 CHECK (held_calls >= 0),
    held_tokens INTEGER NOT NULL DEFAULT 0 CHECK (held_tokens >= 0),
    held_micros INTEGER NOT NULL DEFAULT 0 CHECK (held_micros >= 0),
    last_reserved_at_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (quota_key, day)
) STRICT;

CREATE TABLE ai_budget_days (
    day INTEGER PRIMARY KEY NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_micros INTEGER NOT NULL DEFAULT 0,
    held_micros INTEGER NOT NULL DEFAULT 0 CHECK (held_micros >= 0),
    alerted_at_ms INTEGER
) STRICT;

CREATE TABLE ai_reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quota_key BLOB NOT NULL,
    day INTEGER NOT NULL,
    held_tokens INTEGER NOT NULL,
    held_micros INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX ai_reservations_expiry ON ai_reservations(expires_at_ms);

CREATE TABLE ai_limits (
    quota_key BLOB PRIMARY KEY NOT NULL CHECK (length(quota_key) = 32),
    tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'plus', 'blocked')),
    day_calls INTEGER,
    month_calls INTEGER,
    day_tokens INTEGER,
    month_tokens INTEGER,
    updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE ai_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms INTEGER NOT NULL,
    day INTEGER NOT NULL,
    quota_key BLOB NOT NULL,
    model TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 3),
    outcome TEXT NOT NULL CHECK (outcome IN ('compiled', 'compile_failed', 'refused', 'cut', 'unreadable', 'upstream_error', 'timeout', 'cancelled', 'expired')),
    upstream_status INTEGER,
    input_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_micros INTEGER NOT NULL,
    latency_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX ai_events_day ON ai_events(day);
CREATE INDEX ai_events_at ON ai_events(at_ms);

CREATE TABLE key_owners (
    broker INTEGER NOT NULL,
    key_fingerprint TEXT NOT NULL CHECK (length(key_fingerprint) = 64 AND key_fingerprint NOT GLOB '*[^0-9a-f]*'),
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    place TEXT NOT NULL CHECK (place IN ('web', 'app', 'gateway')),
    holder TEXT NOT NULL CHECK (length(holder) = 32 AND holder NOT GLOB '*[^0-9a-f]*'),
    device_fingerprint TEXT,
    claimed_at_ms INTEGER NOT NULL,
    beat_at_ms INTEGER NOT NULL,
    PRIMARY KEY (broker, key_fingerprint)
) STRICT;

CREATE INDEX key_owners_account ON key_owners(account_id);

CREATE TABLE order_intents (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    broker INTEGER NOT NULL,
    broker_account TEXT NOT NULL,
    command TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('gateway', 'web', 'app')),
    at_ms INTEGER NOT NULL,
    result TEXT,
    settled_at_ms INTEGER,
    kind TEXT NOT NULL GENERATED ALWAYS AS (json_extract(command, '$.type')) STORED CHECK (kind IN ('place', 'amend', 'cancel')),
    lapsed INTEGER NOT NULL DEFAULT 0 CHECK (lapsed IN (0, 1)),
    send_started_at_ms INTEGER,
    PRIMARY KEY (account_id, idempotency_key)
) STRICT;

CREATE INDEX order_intents_open_place ON order_intents(account_id, broker, broker_account)
    WHERE result IS NULL AND kind = 'place';

CREATE TABLE service_settings (
    singleton INTEGER PRIMARY KEY NOT NULL DEFAULT 1 CHECK (singleton = 1),
    signup TEXT NOT NULL CHECK (signup IN ('open', 'paused')),
    max_accounts INTEGER CHECK (max_accounts IS NULL OR max_accounts >= 0),
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TRIGGER accounts_no_update_closing BEFORE UPDATE ON accounts
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER identities_no_insert_closing BEFORE INSERT ON identities
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER identities_no_update_closing BEFORE UPDATE ON identities
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER sessions_no_insert_closing BEFORE INSERT ON sessions
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER sessions_no_update_closing BEFORE UPDATE ON sessions
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER account_cells_no_insert_closing BEFORE INSERT ON account_cells
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER account_cells_no_update_closing BEFORE UPDATE ON account_cells
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER documents_no_insert_closing BEFORE INSERT ON documents
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER documents_no_update_closing BEFORE UPDATE ON documents
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER audit_log_no_insert_closing BEFORE INSERT ON audit_log
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER device_keys_no_insert_closing BEFORE INSERT ON device_keys
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER device_keys_no_update_closing BEFORE UPDATE ON device_keys
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER accumulate_leases_no_insert_closing BEFORE INSERT ON accumulate_leases
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER accumulate_leases_no_update_closing BEFORE UPDATE ON accumulate_leases
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER accumulate_runs_no_insert_closing BEFORE INSERT ON accumulate_runs
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER accumulate_runs_no_update_closing BEFORE UPDATE ON accumulate_runs
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER accumulate_claims_no_insert_closing BEFORE INSERT ON accumulate_claims
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER accumulate_claims_no_update_closing BEFORE UPDATE ON accumulate_claims
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER vault_blobs_no_insert_closing BEFORE INSERT ON vault_blobs
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER vault_blobs_no_update_closing BEFORE UPDATE ON vault_blobs
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER key_owners_no_insert_closing BEFORE INSERT ON key_owners
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER key_owners_no_update_closing BEFORE UPDATE ON key_owners
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER order_intents_no_insert_closing BEFORE INSERT ON order_intents
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER order_intents_no_update_closing BEFORE UPDATE ON order_intents
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;
