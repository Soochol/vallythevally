ALTER TABLE layout_windows ADD COLUMN similar TEXT CHECK (similar IS NULL OR (kind = 'similar' AND json_valid(similar)));
