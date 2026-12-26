ALTER TABLE service_settings ADD COLUMN visitor_access TEXT CHECK (visitor_access IN ('closed', 'charts', 'realtime'));
