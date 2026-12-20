CREATE TABLE community_images (
    id TEXT PRIMARY KEY NOT NULL,
    owner_account TEXT,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE community_posts (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    author_account TEXT,
    author_name_snapshot TEXT NOT NULL,
    author_is_operator INTEGER NOT NULL CHECK (author_is_operator IN (0, 1)),
    pinned_notice INTEGER NOT NULL CHECK (pinned_notice IN (0, 1)),
    editor_pick INTEGER NOT NULL CHECK (editor_pick IN (0, 1)),
    hidden INTEGER NOT NULL CHECK (hidden IN (0, 1)),
    hidden_reason TEXT,
    auto_folded INTEGER NOT NULL CHECK (auto_folded IN (0, 1)),
    report_reviewed_at_ms INTEGER,
    vote_count INTEGER NOT NULL DEFAULT 0,
    comment_count INTEGER NOT NULL DEFAULT 0,
    report_count INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_posts_kind_created ON community_posts(kind, created_at_ms DESC);
CREATE INDEX idx_community_posts_author ON community_posts(author_account);

CREATE TABLE community_post_symbols (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    ord INTEGER NOT NULL,
    PRIMARY KEY (post_id, symbol)
) STRICT;

CREATE INDEX idx_community_post_symbols_symbol ON community_post_symbols(symbol, post_id);

CREATE TABLE community_post_images (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    image_id TEXT NOT NULL REFERENCES community_images(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    PRIMARY KEY (post_id, ord)
) STRICT;

CREATE TABLE community_comments (
    id TEXT PRIMARY KEY NOT NULL,
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    author_account TEXT,
    author_name_snapshot TEXT NOT NULL,
    author_is_operator INTEGER NOT NULL CHECK (author_is_operator IN (0, 1)),
    hidden INTEGER NOT NULL CHECK (hidden IN (0, 1)),
    hidden_reason TEXT,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_comments_post ON community_comments(post_id, created_at_ms);

CREATE TABLE community_votes (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (post_id, account_id)
) STRICT;

CREATE TABLE community_reports (
    id TEXT PRIMARY KEY NOT NULL,
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    reporter_account TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    reviewed_by TEXT,
    reviewed_at_ms INTEGER,
    UNIQUE (target_kind, target_id, reporter_account)
) STRICT;

CREATE INDEX idx_community_reports_status_created ON community_reports(status, created_at_ms DESC);

CREATE TABLE community_chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT,
    author_name_snapshot TEXT NOT NULL,
    author_is_operator INTEGER NOT NULL CHECK (author_is_operator IN (0, 1)),
    body TEXT NOT NULL,
    hidden INTEGER NOT NULL CHECK (hidden IN (0, 1)),
    deleted_at_ms INTEGER,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_chat_created ON community_chat_messages(created_at_ms);

CREATE TABLE community_broadcasts (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    notice_post_id TEXT,
    visible_until_ms INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    retracted_at_ms INTEGER,
    retracted_by TEXT
) STRICT;

CREATE TABLE community_broadcast_dismissals (
    broadcast_id TEXT NOT NULL REFERENCES community_broadcasts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    dismissed_at_ms INTEGER NOT NULL,
    PRIMARY KEY (broadcast_id, account_id)
) STRICT;

CREATE TABLE community_broadcast_reads (
    broadcast_id TEXT NOT NULL REFERENCES community_broadcasts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    read_at_ms INTEGER NOT NULL,
    PRIMARY KEY (broadcast_id, account_id)
) STRICT;

CREATE TABLE community_inbox_items (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    ref_id TEXT,
    read_at_ms INTEGER,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_inbox_account ON community_inbox_items(account_id, created_at_ms);

CREATE TABLE community_mutes (
    account_id TEXT NOT NULL,
    muted_account_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (account_id, muted_account_id)
) STRICT;

CREATE TABLE community_sanctions (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL,
    duration TEXT NOT NULL,
    reason TEXT NOT NULL,
    expires_at_ms INTEGER,
    issued_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    lifted_at_ms INTEGER
) STRICT;

CREATE INDEX idx_community_sanctions_account ON community_sanctions(account_id);

CREATE TABLE community_live_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    target_account TEXT,
    symbol TEXT,
    payload TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_live_events_created ON community_live_events(created_at_ms);
