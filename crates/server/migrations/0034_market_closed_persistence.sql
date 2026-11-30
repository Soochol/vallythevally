ALTER TABLE order_commands
  ADD COLUMN market_closed INTEGER NOT NULL DEFAULT 0 CHECK (market_closed IN (0, 1));

CREATE TABLE accumulate_closed_days (
  trading_day INTEGER PRIMARY KEY CHECK (trading_day BETWEEN 19700101 AND 99991231),
  recorded_at INTEGER NOT NULL
) STRICT;
