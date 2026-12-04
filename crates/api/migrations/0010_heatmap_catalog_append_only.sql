CREATE OR REPLACE FUNCTION heatmap_catalog_versions_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'heatmap_catalog_versions는 덧붙이기만 한다';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS heatmap_catalog_versions_append_only ON heatmap_catalog_versions;

CREATE TRIGGER heatmap_catalog_versions_append_only
    BEFORE UPDATE OR DELETE ON heatmap_catalog_versions
    FOR EACH ROW EXECUTE FUNCTION heatmap_catalog_versions_append_only();

CREATE TRIGGER heatmap_catalog_versions_no_truncate
    BEFORE TRUNCATE ON heatmap_catalog_versions
    FOR EACH STATEMENT EXECUTE FUNCTION heatmap_catalog_versions_append_only();
