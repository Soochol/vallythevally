ALTER TABLE sessions ADD COLUMN provider TEXT CHECK (provider IN ('google', 'naver', 'email'));
