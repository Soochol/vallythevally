ALTER TABLE strategies ADD COLUMN origin TEXT CHECK (origin IS NULL OR json_valid(origin));
