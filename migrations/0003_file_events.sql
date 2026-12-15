CREATE TABLE IF NOT EXISTS file_events (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS file_events_pending ON file_events(status, retry_at, id);
CREATE TABLE IF NOT EXISTS file_event_deliveries (
  event_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  PRIMARY KEY (event_id, job_id),
  FOREIGN KEY (event_id) REFERENCES file_events(id) ON DELETE CASCADE
);

ALTER TABLE sync_snapshots ADD COLUMN target_version TEXT;

CREATE TABLE IF NOT EXISTS system_write_log (
  id TEXT PRIMARY KEY,
  bucket_name TEXT NOT NULL,
  path TEXT NOT NULL,
  payload TEXT,
  stage TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS system_write_log_stage ON system_write_log(stage, updated_at);
