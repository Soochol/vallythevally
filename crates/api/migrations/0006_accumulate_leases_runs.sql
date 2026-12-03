CREATE TABLE accumulate_leases (
    account_id BYTEA PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    device_key BYTEA NOT NULL,
    envelope TEXT NOT NULL,
    expires_at_ms BIGINT NOT NULL,
    granted_at_ms BIGINT NOT NULL
);

CREATE TABLE accumulate_runs (
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    run_date TEXT NOT NULL,
    at_ms BIGINT NOT NULL,
    reply JSONB NOT NULL,
    PRIMARY KEY (account_id, rule_id, run_date)
);

CREATE INDEX accumulate_runs_recent ON accumulate_runs(account_id, at_ms DESC);
