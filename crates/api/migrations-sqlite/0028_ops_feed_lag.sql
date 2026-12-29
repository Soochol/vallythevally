CREATE TABLE ops_quote_lag_minutes (
    minute INTEGER NOT NULL,
    key_name TEXT NOT NULL,
    books INTEGER NOT NULL CHECK (books > 0),
    median_secs INTEGER NOT NULL CHECK (median_secs >= 0),
    max_secs INTEGER NOT NULL CHECK (max_secs >= median_secs),
    PRIMARY KEY (minute, key_name)
) WITHOUT ROWID;

CREATE TABLE ops_network_minutes (
    minute INTEGER PRIMARY KEY,
    gateway_ms INTEGER CHECK (gateway_ms IS NULL OR gateway_ms >= 0),
    gateway_lost INTEGER CHECK (gateway_lost IS NULL OR gateway_lost >= 0),
    internet_ms INTEGER CHECK (internet_ms IS NULL OR internet_ms >= 0),
    internet_lost INTEGER CHECK (internet_lost IS NULL OR internet_lost >= 0)
);
