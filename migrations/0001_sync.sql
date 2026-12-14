-- Folder 2.0 P3 sync engine (Cloudflare D1 / SQLite dialect).
-- Apply with: wrangler d1 migrations apply folder-sync --remote
-- Deploys do not run migrations automatically.

CREATE TABLE IF NOT EXISTS sync_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  source_storage_id TEXT NOT NULL DEFAULT 'primary',
  source_prefix TEXT NOT NULL DEFAULT '',
  target_storage_id TEXT NOT NULL,
  target_prefix TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'incremental',
  schedule_kind TEXT NOT NULL DEFAULT 'manual',
  schedule_every_minutes INTEGER,
  schedule_expr TEXT,
  schedule_tz TEXT,
  includes TEXT NOT NULL DEFAULT '["*"]',
  excludes TEXT NOT NULL DEFAULT '[]',
  conflict TEXT NOT NULL DEFAULT 'newer',
  delete_policy TEXT NOT NULL DEFAULT 'keep',
  mirror_deletes INTEGER NOT NULL DEFAULT 0,
  delete_threshold INTEGER NOT NULL DEFAULT 100,
  delete_source INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 3,
  event_trigger INTEGER NOT NULL DEFAULT 0,
  weekly_full_verify INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER,
  last_run_at INTEGER,
  last_success_at INTEGER,
  paused_reason TEXT,
  failed_paths TEXT NOT NULL DEFAULT '[]',
  lock_until INTEGER NOT NULL DEFAULT 0,
  legacy INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_jobs_due ON sync_jobs (enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_target ON sync_jobs (target_storage_id, target_prefix);

CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  legacy_job_id TEXT,
  trigger TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'scan',
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  lease_until INTEGER NOT NULL DEFAULT 0,
  cursor TEXT,
  scanned INTEGER NOT NULL DEFAULT 0,
  copied INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_job ON sync_runs (job_id, started_at);
CREATE INDEX IF NOT EXISTS idx_sync_runs_status ON sync_runs (status, lease_until);

-- File-level work items double as the execution journal and resume checkpoints.
CREATE TABLE IF NOT EXISTS transfer_items (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  target_path TEXT NOT NULL,
  op TEXT NOT NULL DEFAULT 'put',
  status TEXT NOT NULL DEFAULT 'pending',
  size INTEGER NOT NULL DEFAULT 0,
  source_version TEXT NOT NULL DEFAULT '',
  target_version TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transfer_items_run ON transfer_items (run_id, status);
CREATE INDEX IF NOT EXISTS idx_transfer_items_retry ON transfer_items (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_transfer_items_job ON transfer_items (job_id, source_path);

CREATE TABLE IF NOT EXISTS sync_snapshots (
  job_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  target_path TEXT NOT NULL,
  version TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, source_path)
);

CREATE INDEX IF NOT EXISTS idx_sync_snapshots_job ON sync_snapshots (job_id, synced_at);
