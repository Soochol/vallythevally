ALTER TABLE accumulate_claims
    ADD COLUMN origin TEXT NOT NULL DEFAULT 'server' CHECK (origin IN ('app', 'server'));
