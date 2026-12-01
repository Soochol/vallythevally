CREATE TABLE strategies (
  id         TEXT    PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name       TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  source     TEXT    NOT NULL CHECK (length(CAST(source AS BLOB)) <= 65536),
  last_run   TEXT    CHECK (last_run IS NULL OR json_valid(last_run)),
  updated_at INTEGER NOT NULL,
  revision   INTEGER NOT NULL CHECK (revision >= 0)
) STRICT;

CREATE TABLE sync_documents_with_strategies (
  kind           TEXT    NOT NULL CHECK (kind IN ('watchlists', 'screens', 'ui_state', 'layout', 'drawing', 'heatmap_themes', 'strategy')),
  id             TEXT    NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  revision       INTEGER NOT NULL CHECK (revision >= 0),
  acked_revision INTEGER CHECK (acked_revision IS NULL OR acked_revision >= 0),
  deleted        INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  PRIMARY KEY (kind, id)
) STRICT;
INSERT INTO sync_documents_with_strategies (kind, id, revision, acked_revision, deleted) SELECT kind, id, revision, acked_revision, deleted FROM sync_documents;
DROP TABLE sync_documents;
ALTER TABLE sync_documents_with_strategies RENAME TO sync_documents;
