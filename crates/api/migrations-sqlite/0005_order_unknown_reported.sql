ALTER TABLE order_intents ADD COLUMN unknown_reported INTEGER NOT NULL DEFAULT 0 CHECK (unknown_reported IN (0, 1));
