CREATE TABLE IF NOT EXISTS order_command_audit (
  command_id TEXT    PRIMARY KEY REFERENCES order_commands(command_id),
  reported   INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0, 1)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS order_command_audit_pending ON order_command_audit (reported) WHERE reported = 0;
