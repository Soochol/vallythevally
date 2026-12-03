ALTER TABLE layout_windows ADD COLUMN watch_view TEXT CHECK (watch_view IS NULL OR (kind = 'watchlist' AND json_valid(watch_view)));
