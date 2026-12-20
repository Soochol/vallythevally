ALTER TABLE order_intents ADD COLUMN confirm_high_value INTEGER NOT NULL DEFAULT 0 CHECK (confirm_high_value IN (0, 1));
