ALTER TABLE layout_windows ADD COLUMN tape_matrix TEXT CHECK (tape_matrix IS NULL OR (kind = 'tape_matrix' AND json_valid(tape_matrix)));
