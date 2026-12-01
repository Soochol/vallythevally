CREATE TABLE llm_usage (
  user_id TEXT NOT NULL CHECK (length(user_id) BETWEEN 1 AND 200),
  day INTEGER NOT NULL CHECK (day BETWEEN 19700101 AND 99991231),
  calls INTEGER NOT NULL CHECK (calls >= 0),
  input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
  PRIMARY KEY (user_id, day)
) STRICT;

CREATE TABLE llm_limits (
  user_id TEXT PRIMARY KEY CHECK (length(user_id) BETWEEN 1 AND 200),
  day_calls INTEGER CHECK (day_calls IS NULL OR day_calls >= 0),
  month_calls INTEGER CHECK (month_calls IS NULL OR month_calls >= 0),
  day_tokens INTEGER CHECK (day_tokens IS NULL OR day_tokens >= 0),
  month_tokens INTEGER CHECK (month_tokens IS NULL OR month_tokens >= 0)
) STRICT;
