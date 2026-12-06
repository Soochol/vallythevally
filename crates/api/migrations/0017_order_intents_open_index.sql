CREATE TABLE order_intents (
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    broker SMALLINT NOT NULL,
    broker_account TEXT NOT NULL,
    command TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('gateway', 'web', 'app')),
    at_ms BIGINT NOT NULL,
    result TEXT NULL,
    settled_at_ms BIGINT NULL,
    PRIMARY KEY (account_id, idempotency_key)
);

CREATE INDEX order_intents_open ON order_intents (account_id, broker, broker_account) WHERE result IS NULL;
