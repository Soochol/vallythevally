CREATE TABLE IF NOT EXISTS trading_entry_contexts (
    account_ref TEXT NOT NULL,
    day TEXT NOT NULL,
    order_no TEXT NOT NULL,
    code TEXT NOT NULL,
    rule_version INTEGER NOT NULL,
    context_json TEXT NOT NULL,
    PRIMARY KEY (account_ref, day, order_no, code)
);
