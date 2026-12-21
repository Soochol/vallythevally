CREATE TABLE user_requests (
    id TEXT PRIMARY KEY NOT NULL,
    author_account TEXT NOT NULL,
    author_name_snapshot TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('feature', 'bug', 'other')),
    status TEXT NOT NULL CHECK (status IN ('waiting', 'answered', 'done')),
    first_line TEXT NOT NULL,
    screen_context_json TEXT,
    created_at_ms INTEGER NOT NULL,
    last_message_at_ms INTEGER NOT NULL,
    last_message_role TEXT NOT NULL CHECK (last_message_role IN ('user', 'ops')),
    user_read_at_ms INTEGER NOT NULL,
    closed_at_ms INTEGER
) STRICT;

CREATE INDEX idx_user_requests_author ON user_requests(author_account, last_message_at_ms DESC, id DESC);
CREATE INDEX idx_user_requests_ops_waiting ON user_requests(status, last_message_at_ms ASC, created_at_ms ASC) WHERE status = 'waiting';
CREATE INDEX idx_user_requests_ops_all ON user_requests(last_message_at_ms DESC, created_at_ms DESC);
CREATE INDEX idx_user_requests_closed_retention ON user_requests(closed_at_ms) WHERE status = 'done' AND closed_at_ms IS NOT NULL;

CREATE TABLE user_request_messages (
    id TEXT PRIMARY KEY NOT NULL,
    request_id TEXT NOT NULL REFERENCES user_requests(id) ON DELETE CASCADE,
    author_role TEXT NOT NULL CHECK (author_role IN ('user', 'ops')),
    author_account TEXT,
    author_name_snapshot TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_user_request_messages_req ON user_request_messages(request_id, created_at_ms ASC);

CREATE TABLE user_request_images (
    id TEXT PRIMARY KEY NOT NULL,
    owner_account TEXT NOT NULL,
    request_id TEXT REFERENCES user_requests(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_user_request_images_req ON user_request_images(request_id, position ASC);
CREATE INDEX idx_user_request_images_owner ON user_request_images(owner_account);
CREATE INDEX idx_user_request_images_orphan ON user_request_images(created_at_ms) WHERE request_id IS NULL;

CREATE TABLE user_request_submissions (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_user_request_submissions_window ON user_request_submissions(account_id, created_at_ms ASC);
