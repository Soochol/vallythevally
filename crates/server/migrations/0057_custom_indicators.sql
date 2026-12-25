CREATE TABLE custom_indicators (
  id         TEXT    PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name       TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  source     TEXT    NOT NULL CHECK (length(CAST(source AS BLOB)) <= 32768),
  look       TEXT    NOT NULL CHECK (json_valid(look)),
  updated_at INTEGER NOT NULL,
  revision   INTEGER NOT NULL CHECK (revision >= 0)
) STRICT;
