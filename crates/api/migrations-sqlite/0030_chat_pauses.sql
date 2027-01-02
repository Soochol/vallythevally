CREATE TABLE community_chat_pauses (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('repeat', 'burst')),
    step INTEGER NOT NULL CHECK (step > 0),
    started_at_ms INTEGER NOT NULL,
    until_ms INTEGER NOT NULL,
    lifted_at_ms INTEGER
) STRICT;

CREATE INDEX idx_community_chat_pauses_account ON community_chat_pauses(account_id, started_at_ms);
CREATE INDEX idx_community_chat_pauses_started ON community_chat_pauses(started_at_ms);
