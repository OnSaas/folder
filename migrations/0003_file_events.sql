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

CREATE TABLE IF NOT EXISTS file_event_outbox (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  committed INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS file_event_outbox_retry ON file_event_outbox(retry_at);

CREATE TABLE IF NOT EXISTS sync_dead_letters (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  created_at INTEGER NOT NULL,
  replay_requested_at INTEGER,
  replay_claim_until INTEGER NOT NULL DEFAULT 0,
  replayed_at INTEGER
);
CREATE INDEX IF NOT EXISTS sync_dead_letters_replay ON sync_dead_letters(replayed_at, replay_requested_at);

ALTER TABLE sync_runs ADD COLUMN job_configuration TEXT;

CREATE VIEW IF NOT EXISTS sync_job_configurations AS
SELECT id, json_array(
  source_storage_id, source_prefix, target_storage_id, target_prefix,
  mode, schedule_kind, schedule_every_minutes, schedule_expr, schedule_tz,
  includes, excludes, conflict, delete_policy, mirror_deletes, delete_threshold,
  delete_source, retries, event_trigger, weekly_full_verify
) AS config FROM sync_jobs;
