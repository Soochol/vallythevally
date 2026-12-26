ALTER TABLE accounts ADD COLUMN chosen_nickname TEXT;

CREATE TABLE community_chat_mentions (
    chat_id INTEGER NOT NULL REFERENCES community_chat_messages(id) ON DELETE CASCADE,
    start INTEGER NOT NULL CHECK (start >= 0),
    length INTEGER NOT NULL CHECK (length > 0),
    account_id TEXT,
    PRIMARY KEY (chat_id, start)
) STRICT;

CREATE INDEX idx_community_chat_mentions_account ON community_chat_mentions(account_id) WHERE account_id IS NOT NULL;

CREATE TABLE community_chat_calls (
    account_id TEXT NOT NULL,
    chat_id INTEGER NOT NULL REFERENCES community_chat_messages(id) ON DELETE CASCADE,
    seen_at_ms INTEGER,
    PRIMARY KEY (account_id, chat_id)
) STRICT;

CREATE INDEX idx_community_chat_calls_chat ON community_chat_calls(chat_id);
