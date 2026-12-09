ALTER TABLE layout_windows ADD COLUMN flow_view TEXT CHECK (flow_view IS NULL OR (kind IN ('trades', 'program') AND json_valid(flow_view)));
