ALTER TABLE documents DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK (kind IN ('watchlists', 'screens', 'layouts', 'drawings', 'settings', 'heatmap_themes', 'accumulate_rules', 'similar_patterns', 'strategies', 'journal'));
