ALTER TABLE accounts ADD COLUMN audit_seq BIGINT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN audit_head BYTEA NOT NULL DEFAULT '\x0000000000000000000000000000000000000000000000000000000000000000';

ALTER TABLE sessions ADD COLUMN last_refusal_audit_ms BIGINT NOT NULL DEFAULT -9223372036854775808;

CREATE TABLE audit_log (
    account_id BYTEA NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    seq BIGINT NOT NULL CHECK (seq > 0),
    prev_hash BYTEA NOT NULL CHECK (length(prev_hash) = 32),
    hash BYTEA NOT NULL CHECK (length(hash) = 32),
    entry TEXT NOT NULL,
    PRIMARY KEY (account_id, seq)
);

CREATE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'audit_log는 덧붙이기만 한다';
    END IF;
    IF EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
        RAISE EXCEPTION 'audit_log는 계정이 남아 있는 동안 지우지 않는다';
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
