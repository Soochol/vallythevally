CREATE TABLE watch_memo_groups (
  id       TEXT    PRIMARY KEY,
  list_id  TEXT    NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  name     TEXT    NOT NULL,
  icon     TEXT,
  position INTEGER NOT NULL,
  UNIQUE (list_id, position),
  UNIQUE (id, list_id)
) STRICT;

CREATE TABLE watch_memo_group_items (
  group_id TEXT    NOT NULL,
  list_id  TEXT    NOT NULL,
  symbol   TEXT    NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (group_id, symbol),
  UNIQUE (group_id, position),
  FOREIGN KEY (group_id, list_id) REFERENCES watch_memo_groups(id, list_id) ON DELETE CASCADE,
  FOREIGN KEY (list_id, symbol) REFERENCES watchlist_items(list_id, symbol) ON DELETE CASCADE
) STRICT;

INSERT INTO watch_memo_groups (id, list_id, name, position)
SELECT
  id,
  list_id,
  CASE
    WHEN name = '기본' AND (SELECT COUNT(*) FROM watch_groups AS other WHERE other.list_id = watch_groups.list_id) = 1 THEN ''
    ELSE name
  END,
  position
FROM watch_groups;

INSERT INTO watch_memo_group_items (group_id, list_id, symbol, position)
SELECT group_id, list_id, symbol, position FROM watch_group_items;

DROP TABLE watch_group_items;
DROP TABLE watch_groups;
ALTER TABLE watch_memo_groups RENAME TO watch_groups;
ALTER TABLE watch_memo_group_items RENAME TO watch_group_items;
CREATE INDEX watch_group_items_by_item ON watch_group_items (list_id, symbol);
