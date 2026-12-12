CREATE TABLE attempts_v2 (
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    item TEXT NOT NULL CHECK (item IN ('probe','candy','html')),
    reserved_at INTEGER NOT NULL,
    result TEXT,
    wire_request_count INTEGER CHECK (wire_request_count >= 0),
    CHECK (wire_request_count IS NULL OR wire_request_count <= CASE item WHEN 'probe' THEN 2 ELSE 1 END OR result IS 'budget_violation'),
    PRIMARY KEY(job_id,item)
) STRICT;
INSERT INTO attempts_v2 SELECT job_id,item,reserved_at,result,wire_request_count FROM attempts;
DROP TABLE attempts;
ALTER TABLE attempts_v2 RENAME TO attempts;
PRAGMA user_version = 2;
