CREATE TEMP TABLE layout_windows_kept AS
SELECT layout_id, id, position, kind, link,
  CASE kind
    WHEN 'chart' THEN json_object('symbol', symbol, 'venue', venue, 'period', period, 'chartSettings', json(chart_settings))
    WHEN 'order' THEN json_object('venue', venue, 'symbol', symbol)
    WHEN 'watchlist' THEN json_object('list', list, 'view', json(watch_view), 'grid', json(watch_grid))
    WHEN 'screener' THEN json_object('screen', screen)
    WHEN 'ranking' THEN json_object('ranking', json(ranking))
    WHEN 'brokers' THEN json_object('symbol', symbol, 'view', broker_view, 'cards', broker_cards)
    WHEN 'similar' THEN COALESCE(json(similar), '{}')
    WHEN 'index_intraday' THEN COALESCE(json(index_intraday), '{}')
    WHEN 'tape_matrix' THEN COALESCE(json(tape_matrix), '{}')
    WHEN 'investors' THEN json_object('view', json(investor_view))
    WHEN 'news' THEN json_object('scope', news_scope)
    WHEN 'trades' THEN json_object('symbol', symbol)
    WHEN 'book' THEN json_object('symbol', symbol)
    WHEN 'program' THEN json_object('symbol', symbol)
    WHEN 'premarket' THEN json_object('symbol', symbol)
    ELSE '{}'
  END AS state_with_nulls
FROM layout_windows;

DROP TABLE layout_windows;

CREATE TABLE layout_windows (
  layout_id TEXT    NOT NULL REFERENCES layouts(id) ON DELETE CASCADE,
  id        TEXT    NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  position  INTEGER NOT NULL,
  kind      TEXT    NOT NULL,
  link      TEXT    CHECK (link IN ('a','b','c','d','e','f','g','h','i','j')),
  state     TEXT    NOT NULL CHECK (json_valid(state) AND json_type(state) = 'object'),
  PRIMARY KEY (layout_id, id),
  UNIQUE (layout_id, position)
) STRICT;

INSERT INTO layout_windows (layout_id, id, position, kind, link, state)
SELECT layout_id, id, position, kind, link,
  (SELECT json_group_object(
            field.key,
            CASE field.type
              WHEN 'object' THEN json(field.value)
              WHEN 'array' THEN json(field.value)
              WHEN 'true' THEN json('true')
              WHEN 'false' THEN json('false')
              ELSE field.value
            END)
     FROM json_each(kept.state_with_nulls) AS field
    WHERE field.type <> 'null')
FROM layout_windows_kept AS kept;

DROP TABLE layout_windows_kept;
