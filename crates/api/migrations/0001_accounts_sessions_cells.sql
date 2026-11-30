CREATE TABLE accounts (
    id BYTEA PRIMARY KEY CHECK (length(id) = 16),
    provider TEXT NOT NULL CHECK (provider IN ('google', 'naver')),
    created_at BIGINT NOT NULL
);

CREATE TABLE identities (
    provider TEXT NOT NULL CHECK (provider IN ('google', 'naver')),
    subject TEXT NOT NULL,
    account_id BYTEA NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (provider, subject)
);

CREATE TABLE pending_logins (
    idp_state TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    browser_hash BYTEA NOT NULL,
    nonce TEXT NOT NULL,
    idp_code_verifier TEXT,
    expires_at BIGINT NOT NULL
);

CREATE INDEX pending_logins_expiry ON pending_logins(expires_at);

CREATE TABLE sessions (
    token_hash BYTEA PRIMARY KEY,
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    last_used_at BIGINT NOT NULL,
    device_key BYTEA CHECK (device_key IS NULL OR length(device_key) = 65),
    last_ticket_signed_at_ms BIGINT NOT NULL DEFAULT -9223372036854775808
);

CREATE INDEX sessions_account ON sessions(account_id);

CREATE TABLE account_cells (
    account_id BYTEA PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    cell INTEGER NOT NULL CHECK (cell >= 0 AND cell < 65536)
);

CREATE INDEX account_cells_cell ON account_cells(cell);
