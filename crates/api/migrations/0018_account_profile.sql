ALTER TABLE accounts ADD COLUMN nickname TEXT CHECK (nickname IS NULL OR char_length(nickname) BETWEEN 1 AND 100);
ALTER TABLE accounts ADD COLUMN email TEXT CHECK (email IS NULL OR char_length(email) BETWEEN 3 AND 254);
