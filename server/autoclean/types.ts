import type { AutocleanSettings, LogKind, LogRecord, TrashCandidate } from "../../shared/utils/autoclean";

/**
 * Records the cleaner understands. A later store can keep the same records as
 * JSON under the hidden `.folder/` prefix:
 *
 *   .folder/autoclean/settings.json
 *   .folder/autoclean/state.json          written only after a real deletion
 *   .folder/logs/sync-runs/<id>.json
 *   .folder/logs/transfer-items/<id>.json orphan journals whose run is gone
 *   .folder/logs/file-events/<id>.json
 *   .folder/logs/write-log/<id>.json
 *   .folder/logs/event-outbox/<id>.json
 *   .folder/trash/index.json
 *
 * Dead letters are not part of this directory. Sync jobs and snapshots are not
 * either. Swapping the adapter is the migration off D1; the planner and the
 * settings page stay put.
 */
export type AutocleanState = { lastRunAt: number };

export type DeleteResult = { deleted: string[]; failed: string[] };

export type AutocleanDirectory = {
  readSettings(): Promise<unknown>;
  writeSettings(settings: AutocleanSettings): Promise<void>;
  readState(): Promise<AutocleanState | null>;
  writeState(state: AutocleanState): Promise<void>;
  listLogs(kind: LogKind): Promise<LogRecord[]>;
  deleteLogs(kind: LogKind, ids: string[]): Promise<DeleteResult>;
  listTrash(): Promise<TrashCandidate[]>;
  purgeTrash(ids: string[]): Promise<DeleteResult>;
};
