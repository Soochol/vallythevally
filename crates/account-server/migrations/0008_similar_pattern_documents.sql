DROP INDEX setup_strategies_by_birth;
DROP INDEX setup_drawings_by_symbol;
DROP INDEX setup_layouts_by_name;
DROP INDEX setup_documents_seq;
CREATE TABLE setup_documents_with_similar_patterns (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('watchlists', 'screens', 'ui_state', 'layout', 'drawing', 'heatmap_themes', 'strategy', 'similar_pattern')),
    id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    body TEXT,
    size INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    born INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, kind, id),
    CHECK ((deleted = 1) = (body IS NULL))
) STRICT;
INSERT INTO setup_documents_with_similar_patterns (account_id, kind, id, revision, deleted, body, size, seq, born) SELECT account_id, kind, id, revision, deleted, body, size, seq, born FROM setup_documents;
DROP TABLE setup_documents;
ALTER TABLE setup_documents_with_similar_patterns RENAME TO setup_documents;
CREATE UNIQUE INDEX setup_documents_seq ON setup_documents(account_id, seq);
CREATE INDEX setup_drawings_by_symbol ON setup_documents (account_id, json_extract(body, '$.symbol'), json_extract(body, '$.z'), id) WHERE kind = 'drawing' AND deleted = 0;
CREATE INDEX setup_layouts_by_name ON setup_documents (account_id, json_extract(body, '$.name')) WHERE kind = 'layout' AND deleted = 0;
CREATE INDEX setup_strategies_by_birth ON setup_documents (account_id, born, id) WHERE kind = 'strategy' AND deleted = 0;
CREATE INDEX setup_similar_patterns_by_birth ON setup_documents (account_id, born, id) WHERE kind = 'similar_pattern' AND deleted = 0;
