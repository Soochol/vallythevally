CREATE TABLE heatmap_catalog (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    version BIGINT NOT NULL CHECK (version > 0),
    body TEXT NOT NULL,
    size BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL,
    updated_by BYTEA REFERENCES accounts(id) ON DELETE SET NULL
);

CREATE TABLE heatmap_catalog_versions (
    version BIGINT PRIMARY KEY CHECK (version > 0),
    body TEXT NOT NULL,
    published_at_ms BIGINT NOT NULL,
    published_by BYTEA REFERENCES accounts(id) ON DELETE SET NULL,
    via TEXT NOT NULL CHECK (via IN ('session', 'cli')),
    note TEXT,
    added INT NOT NULL,
    removed INT NOT NULL,
    changed INT NOT NULL
);

CREATE FUNCTION heatmap_catalog_versions_append_only() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'heatmap_catalog_versions는 덧붙이기만 한다';
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER heatmap_catalog_versions_append_only BEFORE UPDATE ON heatmap_catalog_versions FOR EACH ROW EXECUTE FUNCTION heatmap_catalog_versions_append_only();
