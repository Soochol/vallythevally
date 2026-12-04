CREATE OR REPLACE FUNCTION heatmap_catalog_versions_append_only() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.published_by IS NOT NULL
            AND NEW.published_by IS NULL
            AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = OLD.published_by)
            AND (NEW.version, NEW.body, NEW.published_at_ms, NEW.via, NEW.note, NEW.added, NEW.removed, NEW.changed)
                IS NOT DISTINCT FROM (OLD.version, OLD.body, OLD.published_at_ms, OLD.via, OLD.note, OLD.added, OLD.removed, OLD.changed)
        THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'heatmap_catalog_versions는 덧붙이기만 한다';
END;
$$ LANGUAGE plpgsql;
