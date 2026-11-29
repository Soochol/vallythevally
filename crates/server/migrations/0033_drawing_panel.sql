ALTER TABLE drawings ADD COLUMN panel TEXT CHECK (panel IS NULL OR json_valid(panel));
