import type { AutocleanSettings, LogKind, LogRecord, TrashCandidate } from "../../shared/utils/autoclean";

/**
 * Settings stay in KV (`settings:autoclean`). The clock is
 * `.folder/autoclean/state.json`, written only after a real deletion.
 * Log rows are the sync store's own objects: runs, dead letters, transfer
 * items, file events, the system write log, and the event outbox. Trash
 * stays in the file index. The planner and the settings page stay put.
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
