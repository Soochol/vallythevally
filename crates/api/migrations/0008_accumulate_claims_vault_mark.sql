CREATE TABLE accumulate_claims (
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    run_date TEXT NOT NULL,
    plan JSONB NOT NULL,
    claimed_at_ms BIGINT NOT NULL,
    PRIMARY KEY (account_id, rule_id, run_date)
);

ALTER TABLE sessions ADD COLUMN last_vault_signed_at_ms BIGINT NOT NULL DEFAULT -9223372036854775808;
