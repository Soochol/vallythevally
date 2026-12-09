CREATE TABLE key_owners (
    broker SMALLINT NOT NULL,
    key_fingerprint TEXT NOT NULL CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    place TEXT NOT NULL CHECK (place IN ('web', 'app', 'gateway')),
    holder TEXT NOT NULL CHECK (holder ~ '^[0-9a-f]{32}$'),
    device_fingerprint TEXT NULL,
    claimed_at_ms BIGINT NOT NULL,
    beat_at_ms BIGINT NOT NULL,
    PRIMARY KEY (broker, key_fingerprint)
);

CREATE INDEX key_owners_account ON key_owners (account_id);
