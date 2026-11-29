CREATE TABLE accumulate_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  paused          INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  daily_limit_won INTEGER NOT NULL DEFAULT 1000000 CHECK (daily_limit_won >= 0),
  updated_at      INTEGER NOT NULL DEFAULT 0
) STRICT;

INSERT OR IGNORE INTO accumulate_settings (id, paused, daily_limit_won, updated_at)
VALUES (1, 0, 1000000, 0);

CREATE TABLE accumulate_rules (
  id             TEXT    PRIMARY KEY CHECK (length(id) > 0),
  code           TEXT    NOT NULL CHECK (length(code) = 6),
  account_ref    TEXT    NOT NULL CHECK (length(account_ref) > 0),
  mode           TEXT    NOT NULL CHECK (mode IN ('dry_run', 'live')),
  basis          TEXT    NOT NULL CHECK (basis IN ('amount', 'quantity')),
  amount_won     INTEGER NOT NULL CHECK (amount_won >= 0),
  quantity       INTEGER NOT NULL CHECK (quantity >= 0),
  carry_enabled  INTEGER NOT NULL CHECK (carry_enabled IN (0, 1)),
  carry_won      INTEGER NOT NULL DEFAULT 0 CHECK (carry_won >= 0),
  cycle          TEXT    NOT NULL CHECK (cycle IN ('daily', 'weekly', 'monthly')),
  weekdays       INTEGER NOT NULL CHECK (weekdays BETWEEN 0 AND 31),
  month_day      INTEGER NOT NULL CHECK (month_day BETWEEN 0 AND 28),
  at_minute      INTEGER NOT NULL CHECK (at_minute BETWEEN 545 AND 915),
  order_kind     TEXT    NOT NULL CHECK (order_kind IN ('market', 'limit_current', 'best_limit')),
  price_cap_won  INTEGER CHECK (price_cap_won IS NULL OR price_cap_won > 0),
  enabled        INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  total_quantity INTEGER NOT NULL DEFAULT 0 CHECK (total_quantity >= 0),
  total_cost_won INTEGER NOT NULL DEFAULT 0 CHECK (total_cost_won >= 0),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  CHECK (
    (basis = 'amount' AND amount_won >= 1000 AND quantity = 0)
    OR (basis = 'quantity' AND quantity >= 1 AND amount_won = 0)
  ),
  CHECK (
    (cycle = 'daily' AND weekdays = 0 AND month_day = 0)
    OR (cycle = 'weekly' AND weekdays BETWEEN 1 AND 31 AND month_day = 0)
    OR (cycle = 'monthly' AND weekdays = 0 AND month_day BETWEEN 0 AND 28)
  )
) STRICT;

CREATE TABLE accumulate_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id           TEXT    NOT NULL CHECK (length(rule_id) > 0),
  trading_day       INTEGER NOT NULL CHECK (trading_day BETWEEN 19700101 AND 99991231),
  trigger           TEXT    NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  outcome           TEXT    NOT NULL CHECK (outcome IN ('pending', 'filled', 'dry_run', 'skipped', 'failed')),
  reason            TEXT    CHECK (
    reason IS NULL OR reason IN (
      'paused',
      'account_unavailable',
      'halted',
      'vi_active',
      'no_price',
      'over_price_cap',
      'under_one_share',
      'over_daily_limit',
      'needs_confirmation',
      'insufficient_cash',
      'unfilled',
      'missed',
      'live_not_ready',
      'broker_rejected',
      'unknown_outcome'
    )
  ),
  code              TEXT    NOT NULL CHECK (length(code) = 6),
  account_ref       TEXT    NOT NULL CHECK (length(account_ref) > 0),
  quantity          INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  price_won         INTEGER NOT NULL DEFAULT 0 CHECK (price_won >= 0),
  amount_won        INTEGER NOT NULL DEFAULT 0 CHECK (amount_won >= 0),
  filled_quantity   INTEGER NOT NULL DEFAULT 0 CHECK (filled_quantity >= 0),
  filled_amount_won INTEGER NOT NULL DEFAULT 0 CHECK (filled_amount_won >= 0),
  command_id        TEXT,
  notified          INTEGER NOT NULL DEFAULT 0 CHECK (notified IN (0, 1)),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX accumulate_runs_scheduled_once
  ON accumulate_runs (rule_id, trading_day)
  WHERE trigger = 'scheduled';

CREATE INDEX accumulate_runs_by_created
  ON accumulate_runs (created_at DESC, id DESC);

CREATE INDEX accumulate_runs_by_rule_day
  ON accumulate_runs (rule_id, trading_day DESC, id DESC);

CREATE INDEX accumulate_runs_by_day_outcome
  ON accumulate_runs (trading_day, outcome);
