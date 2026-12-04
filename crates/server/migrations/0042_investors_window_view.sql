ALTER TABLE layout_windows ADD COLUMN investor_view TEXT CHECK (investor_view IS NULL OR (kind = 'investors' AND json_valid(investor_view)));
