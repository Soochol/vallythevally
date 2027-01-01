CREATE TABLE release_notes (
    version TEXT PRIMARY KEY NOT NULL,
    version_order INTEGER NOT NULL UNIQUE,
    big INTEGER NOT NULL CHECK (big IN (0, 1)),
    items TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    published_at_ms INTEGER,
    published_by TEXT
) STRICT;

CREATE INDEX idx_release_notes_published ON release_notes(published_at_ms) WHERE published_at_ms IS NOT NULL;

CREATE TABLE release_note_marks (
    account_id TEXT PRIMARY KEY NOT NULL,
    read_through_ms INTEGER NOT NULL,
    popup_through_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE release_note_images (
    id TEXT PRIMARY KEY NOT NULL,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    created_at_ms INTEGER NOT NULL
) STRICT;
