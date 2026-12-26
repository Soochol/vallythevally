ALTER TABLE service_settings ADD COLUMN assist_enabled INTEGER CHECK (assist_enabled IN (0, 1));
ALTER TABLE service_settings ADD COLUMN assist_daily_budget_micros INTEGER CHECK (assist_daily_budget_micros BETWEEN 1 AND 100000000);
