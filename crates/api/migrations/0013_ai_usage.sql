ALTER TABLE accounts ADD COLUMN ai_quota_key BYTEA;

UPDATE accounts a SET ai_quota_key = sha256(convert_to('tikk-ai-quota:' || i.provider || ':' || i.subject, 'UTF8'))
FROM identities i WHERE i.account_id = a.id;

UPDATE accounts SET ai_quota_key = sha256(convert_to('tikk-ai-quota:orphan:' || encode(id, 'hex'), 'UTF8')) WHERE ai_quota_key IS NULL;

ALTER TABLE accounts ALTER COLUMN ai_quota_key SET NOT NULL;
ALTER TABLE accounts ADD CONSTRAINT accounts_ai_quota_key_len CHECK (length(ai_quota_key) = 32);
CREATE INDEX accounts_ai_quota_key ON accounts(ai_quota_key);

CREATE TABLE ai_usage_days (
    quota_key BYTEA NOT NULL CHECK (length(quota_key) = 32),
    day DATE NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
    input_tokens BIGINT NOT NULL DEFAULT 0,
    cache_read_tokens BIGINT NOT NULL DEFAULT 0,
    cache_write_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    cost_micros BIGINT NOT NULL DEFAULT 0,
    held_calls INTEGER NOT NULL DEFAULT 0 CHECK (held_calls >= 0),
    held_tokens BIGINT NOT NULL DEFAULT 0 CHECK (held_tokens >= 0),
    held_micros BIGINT NOT NULL DEFAULT 0 CHECK (held_micros >= 0),
    last_reserved_at_ms BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (quota_key, day)
);

CREATE TABLE ai_budget_days (
    day DATE PRIMARY KEY,
    calls INTEGER NOT NULL DEFAULT 0,
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    cost_micros BIGINT NOT NULL DEFAULT 0,
    held_micros BIGINT NOT NULL DEFAULT 0 CHECK (held_micros >= 0),
    alerted_at_ms BIGINT
);

CREATE TABLE ai_reservations (
    id BIGSERIAL PRIMARY KEY,
    quota_key BYTEA NOT NULL,
    day DATE NOT NULL,
    held_tokens BIGINT NOT NULL,
    held_micros BIGINT NOT NULL,
    created_at_ms BIGINT NOT NULL,
    expires_at_ms BIGINT NOT NULL
);

CREATE INDEX ai_reservations_expiry ON ai_reservations(expires_at_ms);

CREATE TABLE ai_limits (
    quota_key BYTEA PRIMARY KEY CHECK (length(quota_key) = 32),
    tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'plus', 'blocked')),
    day_calls INTEGER,
    month_calls INTEGER,
    day_tokens BIGINT,
    month_tokens BIGINT,
    updated_at_ms BIGINT NOT NULL
);

CREATE TABLE ai_events (
    id BIGSERIAL PRIMARY KEY,
    at_ms BIGINT NOT NULL,
    day DATE NOT NULL,
    quota_key BYTEA NOT NULL,
    model TEXT NOT NULL,
    attempt SMALLINT NOT NULL CHECK (attempt BETWEEN 1 AND 3),
    outcome TEXT NOT NULL CHECK (outcome IN ('compiled', 'compile_failed', 'refused', 'cut', 'unreadable', 'upstream_error', 'timeout', 'cancelled', 'expired')),
    upstream_status SMALLINT,
    input_tokens BIGINT NOT NULL,
    cache_read_tokens BIGINT NOT NULL,
    cache_write_tokens BIGINT NOT NULL,
    output_tokens BIGINT NOT NULL,
    cost_micros BIGINT NOT NULL,
    latency_ms INTEGER NOT NULL
);

CREATE INDEX ai_events_day ON ai_events(day);
