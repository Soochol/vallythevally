ALTER TABLE service_settings ADD COLUMN visitor_symbols INTEGER;
ALTER TABLE service_settings ADD COLUMN visitor_connections_per_address INTEGER;
ALTER TABLE service_settings ADD COLUMN connections_per_account INTEGER CHECK ((visitor_symbols IS NULL AND visitor_connections_per_address IS NULL AND connections_per_account IS NULL) OR (visitor_symbols IS NOT NULL AND visitor_connections_per_address IS NOT NULL AND connections_per_account IS NOT NULL AND visitor_symbols BETWEEN 1 AND 100 AND visitor_connections_per_address BETWEEN 1 AND 100 AND connections_per_account BETWEEN 1 AND 50));
ALTER TABLE service_settings ADD COLUMN assist_day_calls INTEGER;
ALTER TABLE service_settings ADD COLUMN assist_month_calls INTEGER CHECK ((assist_day_calls IS NULL AND assist_month_calls IS NULL) OR (assist_day_calls IS NOT NULL AND assist_month_calls IS NOT NULL AND assist_day_calls BETWEEN 1 AND 1000 AND assist_month_calls BETWEEN 1 AND 10000 AND assist_day_calls <= assist_month_calls));
ALTER TABLE service_settings ADD COLUMN mail_daily_limit INTEGER CHECK (mail_daily_limit BETWEEN 1 AND 10000);
