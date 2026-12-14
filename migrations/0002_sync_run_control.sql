ALTER TABLE sync_runs ADD COLUMN stop_requested TEXT;
ALTER TABLE sync_runs ADD COLUMN current_path TEXT;
ALTER TABLE sync_runs ADD COLUMN worker_token TEXT;
ALTER TABLE sync_runs ADD COLUMN worker_until INTEGER NOT NULL DEFAULT 0;
