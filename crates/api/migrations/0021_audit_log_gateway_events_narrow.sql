DROP INDEX IF EXISTS audit_log_gateway_at;

CREATE INDEX audit_log_gateway_at ON audit_log (((entry::jsonb ->> 'atMs')::bigint))
    WHERE (entry::jsonb #>> '{event,type}') IN ('broker_connected', 'broker_disconnected', 'order_intent');
