ALTER TABLE layout_windows ADD COLUMN index_intraday TEXT CHECK (index_intraday IS NULL OR (kind = 'index_intraday' AND json_valid(index_intraday)));
