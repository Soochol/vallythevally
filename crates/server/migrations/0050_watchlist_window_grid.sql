ALTER TABLE layout_windows ADD COLUMN watch_grid TEXT CHECK (watch_grid IS NULL OR (kind = 'watchlist' AND json_valid(watch_grid)));
