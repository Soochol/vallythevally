ALTER TABLE layout_windows ADD COLUMN news_scope TEXT CHECK (news_scope IS NULL OR (kind = 'news' AND news_scope IN ('symbol', 'all')));
