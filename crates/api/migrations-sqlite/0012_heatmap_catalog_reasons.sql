ALTER TABLE heatmap_catalog_versions ADD COLUMN reasons TEXT NOT NULL DEFAULT '[]';

DROP TRIGGER heatmap_catalog_versions_no_update;

CREATE TRIGGER heatmap_catalog_versions_no_update BEFORE UPDATE ON heatmap_catalog_versions
WHEN NOT (
    OLD.published_by IS NOT NULL
    AND NEW.published_by IS NULL
    AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = OLD.published_by)
    AND NEW.version IS OLD.version
    AND NEW.body IS OLD.body
    AND NEW.published_at_ms IS OLD.published_at_ms
    AND NEW.via IS OLD.via
    AND NEW.note IS OLD.note
    AND NEW.added IS OLD.added
    AND NEW.removed IS OLD.removed
    AND NEW.changed IS OLD.changed
    AND NEW.reasons IS OLD.reasons
)
BEGIN
    SELECT RAISE(ABORT, 'heatmap_catalog_versions는 덧붙이기만 한다');
END;
