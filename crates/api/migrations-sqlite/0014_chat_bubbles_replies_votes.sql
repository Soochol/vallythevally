ALTER TABLE community_chat_messages ADD COLUMN reply_to_id INTEGER REFERENCES community_chat_messages(id) ON DELETE SET NULL;
ALTER TABLE community_chat_messages ADD COLUMN vote_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE community_chat_votes (
    chat_id INTEGER NOT NULL REFERENCES community_chat_messages(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (chat_id, account_id)
) STRICT;

CREATE INDEX idx_community_chat_votes_account ON community_chat_votes(account_id);
CREATE INDEX idx_community_chat_reply_to ON community_chat_messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
