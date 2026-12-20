CREATE INDEX idx_community_reports_retention ON community_reports(COALESCE(reviewed_at_ms, created_at_ms));
