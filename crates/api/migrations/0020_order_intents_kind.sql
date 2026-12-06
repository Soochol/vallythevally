ALTER TABLE order_intents
    ADD COLUMN kind TEXT GENERATED ALWAYS AS (command::jsonb ->> 'type') STORED NOT NULL CHECK (kind IN ('place', 'amend', 'cancel'));

DROP INDEX IF EXISTS order_intents_open;

CREATE INDEX order_intents_open_place
    ON order_intents (account_id, broker, broker_account)
    WHERE result IS NULL AND kind = 'place';
