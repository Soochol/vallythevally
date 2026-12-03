CREATE TABLE vault_blobs (
    account_id BYTEA PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    version BIGINT NOT NULL CHECK (version > 0),
    blob JSONB NOT NULL,
    updated_at_ms BIGINT NOT NULL
);
