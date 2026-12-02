ALTER TABLE documents DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK (kind IN ('watchlists', 'screens', 'layouts', 'drawings', 'settings', 'heatmap_themes', 'accumulate_rules'));

CREATE TABLE device_keys (
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    fingerprint BYTEA NOT NULL,
    public_key BYTEA NOT NULL,
    registered_at_ms BIGINT NOT NULL,
    PRIMARY KEY (account_id, fingerprint)
);
