ALTER TABLE custom_indicators ADD COLUMN description TEXT CHECK (length(description) BETWEEN 1 AND 80);
ALTER TABLE custom_indicators ADD COLUMN origin_source TEXT CHECK (length(CAST(origin_source AS BLOB)) BETWEEN 1 AND 32768);
