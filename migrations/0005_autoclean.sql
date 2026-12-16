-- One throttle row. Operators who apply migrations get the table here.
-- Deploys do not apply migrations; the cleaner also creates this table
-- on the first real deletion if it is still missing.
-- The row is written only after a cleanup actually deletes something.
-- Defaults are off, so shipping this change does not insert a row.
CREATE TABLE IF NOT EXISTS autoclean_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at INTEGER NOT NULL
);
