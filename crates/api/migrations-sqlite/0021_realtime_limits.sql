ALTER TABLE service_settings ADD COLUMN max_connections INTEGER;
ALTER TABLE service_settings ADD COLUMN max_visitor_connections INTEGER CHECK ((max_connections IS NULL AND max_visitor_connections IS NULL) OR (max_connections IS NOT NULL AND max_visitor_connections IS NOT NULL AND 0 < max_visitor_connections AND max_visitor_connections < max_connections));
