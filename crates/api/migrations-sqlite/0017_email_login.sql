DROP TRIGGER accounts_no_update_closing;
ALTER TABLE accounts ADD COLUMN provider_next TEXT NOT NULL DEFAULT 'google' CHECK (provider_next IN ('google', 'naver', 'email'));
UPDATE accounts SET provider_next = provider;
ALTER TABLE accounts DROP COLUMN provider;
ALTER TABLE accounts RENAME COLUMN provider_next TO provider;
CREATE TRIGGER accounts_no_update_closing BEFORE UPDATE ON accounts
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE INDEX accounts_email_lower ON accounts(lower(email));

CREATE TABLE identities_next (
    provider TEXT NOT NULL CHECK (provider IN ('google', 'naver', 'email')),
    subject TEXT NOT NULL,
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (provider, subject),
    UNIQUE (account_id, provider)
) STRICT;
INSERT INTO identities_next (provider, subject, account_id) SELECT provider, subject, account_id FROM identities;
DROP TABLE identities;
ALTER TABLE identities_next RENAME TO identities;
CREATE TRIGGER identities_no_insert_closing BEFORE INSERT ON identities
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;
CREATE TRIGGER identities_no_update_closing BEFORE UPDATE ON identities
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

ALTER TABLE pending_logins ADD COLUMN offer_hash BLOB;

CREATE TABLE email_logins (
    id INTEGER PRIMARY KEY NOT NULL,
    email TEXT NOT NULL,
    email_hash BLOB NOT NULL,
    browser_hash BLOB NOT NULL,
    link_hash BLOB NOT NULL UNIQUE,
    code_hash BLOB NOT NULL,
    wrong_codes INTEGER NOT NULL DEFAULT 0,
    return_to TEXT NOT NULL,
    app_handoff TEXT,
    offer_hash BLOB,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX email_logins_browser ON email_logins(browser_hash);
CREATE INDEX email_logins_expiry ON email_logins(expires_at);

CREATE TABLE email_sends (
    email_hash BLOB NOT NULL,
    client_hash BLOB NOT NULL,
    sent_at INTEGER NOT NULL
) STRICT;

CREATE INDEX email_sends_email ON email_sends(email_hash, sent_at);
CREATE INDEX email_sends_client ON email_sends(client_hash, sent_at);
CREATE INDEX email_sends_time ON email_sends(sent_at);

CREATE TABLE email_code_failures (
    email_hash BLOB NOT NULL,
    failed_at INTEGER NOT NULL
) STRICT;

CREATE INDEX email_code_failures_email ON email_code_failures(email_hash, failed_at);
CREATE INDEX email_code_failures_time ON email_code_failures(failed_at);

CREATE TABLE login_offers (
    offer_hash BLOB PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('google', 'naver', 'email')),
    subject TEXT NOT NULL,
    email TEXT NOT NULL,
    nickname TEXT,
    return_to TEXT NOT NULL,
    app_handoff TEXT,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX login_offers_expiry ON login_offers(expires_at);
