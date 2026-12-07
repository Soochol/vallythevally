ALTER TABLE accounts ADD COLUMN terms_version TEXT CHECK (terms_version IS NULL OR char_length(terms_version) BETWEEN 1 AND 64);
ALTER TABLE accounts ADD COLUMN terms_accepted_at BIGINT;
ALTER TABLE accounts ADD CONSTRAINT accounts_terms_pair CHECK ((terms_version IS NULL) = (terms_accepted_at IS NULL));

CREATE TABLE service_settings (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    signup TEXT NOT NULL CHECK (signup IN ('open', 'paused')),
    max_accounts BIGINT CHECK (max_accounts IS NULL OR max_accounts >= 0),
    updated_at BIGINT NOT NULL
);
