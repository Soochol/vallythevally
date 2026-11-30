ALTER TABLE accounts ADD COLUMN document_seq BIGINT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN document_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN document_count BIGINT NOT NULL DEFAULT 0;

CREATE TABLE documents (
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('watchlists', 'screens', 'layouts', 'drawings', 'settings')),
    id TEXT NOT NULL,
    version BIGINT NOT NULL CHECK (version > 0),
    deleted BOOLEAN NOT NULL,
    body TEXT,
    size BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL,
    PRIMARY KEY (account_id, kind, id),
    CHECK ((deleted AND body IS NULL AND size = 0) OR (NOT deleted AND body IS NOT NULL))
);

CREATE INDEX documents_changes ON documents(account_id, seq);
