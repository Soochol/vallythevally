CREATE TABLE ops_traffic_minutes (
    minute INTEGER PRIMARY KEY,
    connections INTEGER CHECK (connections IS NULL OR connections >= 0),
    visitor_connections INTEGER CHECK (visitor_connections IS NULL OR visitor_connections >= 0),
    refused_connections INTEGER CHECK (refused_connections IS NULL OR refused_connections >= 0),
    refused_reads INTEGER CHECK (refused_reads IS NULL OR refused_reads >= 0)
);
