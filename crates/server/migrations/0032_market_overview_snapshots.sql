CREATE TABLE market_overview_snapshots (
  metric      TEXT    NOT NULL CHECK (metric IN ('venue_share', 'attribution', 'session_dna', 'broker_book', 'intraday_flow')),
  scope_key   TEXT    NOT NULL CHECK (scope_key IN ('all', 'kospi', 'kosdaq')),
  trading_day TEXT    NOT NULL CHECK (length(trading_day) = 10),
  saved_at    INTEGER NOT NULL CHECK (saved_at >= 0),
  payload     TEXT    NOT NULL CHECK (length(payload) > 0),
  PRIMARY KEY (metric, scope_key)
) STRICT;
