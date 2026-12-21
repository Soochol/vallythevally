CREATE TABLE account_attendance_days (
    account_id BLOB NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day INTEGER NOT NULL,
    PRIMARY KEY (account_id, day)
) STRICT;

CREATE TRIGGER account_attendance_days_no_insert_closing BEFORE INSERT ON account_attendance_days
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;

CREATE TRIGGER account_attendance_days_no_update_closing BEFORE UPDATE ON account_attendance_days
WHEN EXISTS (SELECT 1 FROM account_closures WHERE account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'account_closing'); END;
