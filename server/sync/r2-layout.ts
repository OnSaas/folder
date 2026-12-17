import { createHash } from "node:crypto";
import type {
  SyncJob,
  SyncRun,
  SyncRunPhase,
  SyncSchedule,
  SyncSnapshot,
  SyncStopRequest,
  TransferItem,
} from "../storage/types";
import type { SyncQueueMessage } from "./queue";
import type { FileEvent } from "../utils/file-events";

export const ARCHIVE_AGE_MS = 30 * 86_400_000;
export const ARCHIVE_BATCH = 50;
export const ETAG_RETRY_LIMIT = 5;
export const STATE_ROOT = ".folder";

export type RunDocument = {
  schemaVersion: 1;
  id: string;
  jobId: string;
  trigger: SyncRun["trigger"];
  mode: SyncRun["mode"];
  status: SyncRun["status"];
  phase: SyncRunPhase;
  stopRequested?: SyncStopRequest;
  currentPath?: string;
  version: number;
  startedAt: number;
  finishedAt?: number;
  leaseUntil?: number;
  cursor?: string;
  errors: { path: string; message: string }[];
  jobConfiguration: string | null;
  workerToken: string | null;
  workerUntil: number;
  lockToken: string | null;
};

export type StatsEvent = {
  id: string;
  scanned: number;
  copied: number;
  skipped: number;
  deleted: number;
  failed: number;
  bytes: number;
  totalFiles?: number;
  totalBytes?: number;
  at: number;
  synthetic?: boolean;
};

export type JobLockDocument = {
  token: string;
  until: number;
  jobId: string;
  released?: boolean;
};

export type DeadLetterDocument = {
  id: string;
  runId: string | null;
  message?: SyncQueueMessage;
  attempts?: number;
  queue?: string;
  createdAt: number;
  replayRequestedAt: number | null;
  replayClaimUntil: number;
  replayAttempts?: number;
  replayedAt: number | null;
};

export type OutboxDocument = {
  id: string;
  payload: string;
  committed: number;
  retryAt: number;
};

export type WriteLogDocument = {
  id: string;
  bucketName: string;
  path: string;
  stage: string;
  payload: string;
  updatedAt: number;
};

export type StoredFileEvent = FileEvent & { retryAt: number };

export type IdemPointer = { eventId: string; idempotencyKey: string };

export type DeliveryDocument = { eventId: string; jobId: string; runId: string };

export function emptyStats(): SyncRun["stats"] {
  return { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0, totalFiles: 0, totalBytes: 0 };
}

export function addStats(base: SyncRun["stats"], delta: Partial<SyncRun["stats"]>): SyncRun["stats"] {
  return {
    scanned: base.scanned + (delta.scanned ?? 0),
    copied: base.copied + (delta.copied ?? 0),
    skipped: base.skipped + (delta.skipped ?? 0),
    deleted: base.deleted + (delta.deleted ?? 0),
    failed: base.failed + (delta.failed ?? 0),
    bytes: base.bytes + (delta.bytes ?? 0),
    totalFiles: (base.totalFiles ?? 0) + (delta.totalFiles ?? 0),
    totalBytes: (base.totalBytes ?? 0) + (delta.totalBytes ?? 0),
  };
}

export function sumStats(events: StatsEvent[]): SyncRun["stats"] {
  return events.reduce((total, event) => addStats(total, event), emptyStats());
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function safeObjectId(id: string): string {
  return /^[A-Za-z0-9_-]{1,200}$/.test(id) ? id : sha256(id);
}

export function jobKey(id: string): string {
  return `${STATE_ROOT}/sync/jobs/${safeObjectId(id)}.json`;
}

export function runKey(id: string): string {
  return `${STATE_ROOT}/sync/runs/${safeObjectId(id)}.json`;
}

export function statsPrefix(runId: string): string {
  return `${STATE_ROOT}/sync/runs/${safeObjectId(runId)}/stats/`;
}

export function statsKey(runId: string, eventId: string): string {
  return `${statsPrefix(runId)}${safeObjectId(eventId)}.json`;
}

export function syntheticStatsId(runId: string): string {
  return `legacy-${safeObjectId(runId)}`;
}

export function itemsPrefix(runId: string): string {
  return `${STATE_ROOT}/sync/items/${safeObjectId(runId)}/`;
}

export function itemKey(runId: string, itemId: string): string {
  return `${itemsPrefix(runId)}${safeObjectId(itemId)}.json`;
}

export function snapshotHash(sourcePath: string): string {
  return sha256(sourcePath);
}

export function snapshotsPrefix(jobId: string): string {
  return `${STATE_ROOT}/sync/snapshots/${safeObjectId(jobId)}/`;
}

export function snapshotKey(jobId: string, sourcePath: string): string {
  return `${snapshotsPrefix(jobId)}${snapshotHash(sourcePath)}.json`;
}

export function jobLockKey(jobId: string): string {
  return `${STATE_ROOT}/sync/locks/job-${safeObjectId(jobId)}.json`;
}

export function archiveLockKey(): string {
  return `${STATE_ROOT}/sync/locks/archive.json`;
}

export function eventKey(eventId: string): string {
  return `${STATE_ROOT}/events/${safeObjectId(eventId)}.json`;
}

export function eventIdemKey(idempotencyKey: string): string {
  return `${STATE_ROOT}/events/idem/${sha256(idempotencyKey)}.json`;
}

export function deliveryKey(eventId: string, jobId: string): string {
  return `${STATE_ROOT}/events/${safeObjectId(eventId)}/deliveries/${safeObjectId(jobId)}.json`;
}

export function outboxKey(id: string): string {
  return `${STATE_ROOT}/outbox/${safeObjectId(id)}.json`;
}

export function writeLogKey(id: string): string {
  return `${STATE_ROOT}/write-log/${safeObjectId(id)}.json`;
}

export function deadLetterKey(id: string): string {
  return `${STATE_ROOT}/sync/dead-letters/${safeObjectId(id)}.json`;
}

export function autocleanStateKey(): string {
  return `${STATE_ROOT}/autoclean/state.json`;
}

export type AutocleanStateDocument = { lastRunAt: number };

export function archiveKey(liveKey: string, month: string): string {
  const rest = liveKey.startsWith(`${STATE_ROOT}/`) ? liveKey.slice(STATE_ROOT.length + 1) : liveKey;
  return `${STATE_ROOT}/archive/${month}/${rest}`;
}

export function monthOf(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}

/** Same field order as the former sync_job_configurations view. */
export function jobConfiguration(job: SyncJob): string {
  const schedule = job.schedule;
  return JSON.stringify([
    job.sourceStorageId || "primary",
    job.sourcePrefix || "",
    job.targetStorageId,
    job.targetPrefix || "",
    job.mode,
    schedule.kind,
    schedule.kind === "interval" ? schedule.everyMinutes : null,
    schedule.kind === "cron" ? schedule.expr : null,
    schedule.kind === "cron" ? schedule.tz : null,
    JSON.stringify(job.includes || ["*"]),
    JSON.stringify(job.excludes || []),
    job.conflict,
    job.deletePolicy,
    job.mirrorDeletes ? 1 : 0,
    job.deleteThreshold ?? 100,
    job.deleteSource ? 1 : 0,
    job.retries ?? 3,
    job.eventTrigger ? 1 : 0,
    job.weeklyFullVerify ? 1 : 0,
  ]);
}

export function runToSyncRun(doc: RunDocument, stats: SyncRun["stats"]): SyncRun {
  return {
    schemaVersion: 1,
    id: doc.id,
    jobId: doc.jobId,
    trigger: doc.trigger,
    mode: doc.mode,
    status: doc.status,
    phase: doc.phase,
    stopRequested: doc.stopRequested,
    currentPath: doc.currentPath,
    version: doc.version,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt,
    leaseUntil: doc.leaseUntil,
    cursor: doc.cursor,
    stats,
    errors: doc.errors ?? [],
  };
}

function num(value: unknown, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value: unknown) {
  return num(value) === 1;
}

/** Null or a missing column stays absent. Invalid JSON does not fail the copy. */
export function sourceFoldersFromRow(value: unknown): string[] | undefined {
  if (value == null || value === "") return undefined;
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.map(String) : undefined;
  } catch {
    return undefined;
  }
}

function jsonArray(value: unknown, fallback: string[] = []): string[] {
  try {
    const parsed = JSON.parse(String(value ?? ""));
    return Array.isArray(parsed) ? parsed.map(String) : fallback;
  } catch {
    return fallback;
  }
}

function sourceFolderFields(value: unknown): { sourceFolders?: string[] } {
  const sourceFolders = sourceFoldersFromRow(value);
  return sourceFolders ? { sourceFolders } : {};
}

function scheduleFromRow(row: Record<string, unknown>): SyncSchedule {
  const kind = String(row.schedule_kind || "manual");
  if (kind === "interval") {
    return { kind: "interval", everyMinutes: Math.max(1, num(row.schedule_every_minutes, 60)) };
  }
  if (kind === "cron") {
    return {
      kind: "cron",
      expr: String(row.schedule_expr || "0 * * * *"),
      tz: String(row.schedule_tz || "UTC"),
    };
  }
  return { kind: "manual" };
}

export function jobFromRow(row: Record<string, unknown>): SyncJob {
  return {
    schemaVersion: 1,
    id: String(row.id),
    name: String(row.name || ""),
    enabled: bool(row.enabled),
    sourceStorageId: String(row.source_storage_id || "primary"),
    sourcePrefix: String(row.source_prefix || ""),
    ...sourceFolderFields(row.source_folders),
    targetStorageId: String(row.target_storage_id || ""),
    targetPrefix: String(row.target_prefix || ""),
    mode: String(row.mode || "incremental") as SyncJob["mode"],
    deletePolicy: String(row.delete_policy || "keep") as SyncJob["deletePolicy"],
    conflict: String(row.conflict || "newer") as SyncJob["conflict"],
    includes: jsonArray(row.includes, ["*"]),
    excludes: jsonArray(row.excludes),
    schedule: scheduleFromRow(row),
    eventTrigger: bool(row.event_trigger),
    retries: num(row.retries, 3),
    mirrorDeletes: bool(row.mirror_deletes),
    deleteThreshold: num(row.delete_threshold, 100),
    deleteSource: bool(row.delete_source),
    weeklyFullVerify: bool(row.weekly_full_verify),
    pausedReason: row.paused_reason == null ? null : String(row.paused_reason),
    nextRunAt: row.next_run_at == null ? undefined : num(row.next_run_at),
    lastRunAt: row.last_run_at == null ? undefined : num(row.last_run_at),
    lastSuccessStartedAt: row.last_success_at == null ? undefined : num(row.last_success_at),
    failedPaths: jsonArray(row.failed_paths),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

export function runDocumentFromRow(row: Record<string, unknown>): RunDocument {
  const error = row.error == null ? null : String(row.error);
  return {
    schemaVersion: 1,
    id: String(row.id),
    jobId: String(row.job_id),
    trigger: String(row.trigger || "schedule") as SyncRun["trigger"],
    mode: String(row.mode || "incremental") as SyncRun["mode"],
    status: String(row.status || "queued") as SyncRun["status"],
    phase: String(row.phase || "scan") as SyncRunPhase,
    stopRequested: row.stop_requested ? String(row.stop_requested) as SyncStopRequest : undefined,
    currentPath: row.current_path ? String(row.current_path) : undefined,
    version: num(row.version),
    startedAt: num(row.started_at),
    finishedAt: row.finished_at == null ? undefined : num(row.finished_at),
    leaseUntil: row.lease_until == null ? undefined : num(row.lease_until),
    cursor: row.cursor == null ? undefined : String(row.cursor),
    errors: error == null ? [] : [{ path: "", message: error }],
    jobConfiguration: row.job_configuration == null ? null : String(row.job_configuration),
    workerToken: row.worker_token == null ? null : String(row.worker_token),
    workerUntil: num(row.worker_until),
    lockToken: null,
  };
}

export function statsFromRow(row: Record<string, unknown>): SyncRun["stats"] {
  return {
    scanned: num(row.scanned),
    copied: num(row.copied),
    skipped: num(row.skipped),
    deleted: num(row.deleted),
    failed: num(row.failed),
    bytes: num(row.bytes),
    totalFiles: num(row.total_files),
    totalBytes: num(row.total_bytes),
  };
}

export function itemFromRow(row: Record<string, unknown>): TransferItem {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    jobId: String(row.job_id),
    sourcePath: String(row.source_path),
    targetPath: String(row.target_path),
    op: String(row.op || "put") as TransferItem["op"],
    status: String(row.status || "pending") as TransferItem["status"],
    size: num(row.size),
    sourceVersion: String(row.source_version || ""),
    targetVersion: row.target_version == null ? null : String(row.target_version),
    attempts: num(row.attempts),
    nextAttemptAt: row.next_attempt_at == null ? null : num(row.next_attempt_at),
    error: row.error == null ? null : String(row.error),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

export function snapshotFromRow(row: Record<string, unknown>): SyncSnapshot {
  return {
    jobId: String(row.job_id),
    sourcePath: String(row.source_path),
    targetPath: String(row.target_path),
    version: String(row.version || ""),
    targetVersion: row.target_version == null ? undefined : String(row.target_version),
    size: num(row.size),
    syncedAt: num(row.synced_at),
  };
}

export type MigrationObject = { key: string; body: unknown; kind: string };

export type D1ExportTables = {
  sync_jobs?: Record<string, unknown>[];
  sync_runs?: Record<string, unknown>[];
  transfer_items?: Record<string, unknown>[];
  sync_snapshots?: Record<string, unknown>[];
  file_events?: Record<string, unknown>[];
  file_event_deliveries?: Record<string, unknown>[];
  file_event_outbox?: Record<string, unknown>[];
  system_write_log?: Record<string, unknown>[];
  sync_dead_letters?: Record<string, unknown>[];
  autoclean_state?: Record<string, unknown>[];
};

function push(objects: MigrationObject[], kind: string, key: string, body: unknown) {
  objects.push({ kind, key, body });
}

/**
 * Map a full D1 export onto `.folder/` objects. Historical run counters become
 * one synthetic stats event. A lock file is written only when lock_until is still
 * in the future, and that token is stored on the job's active run.
 */
export function documentsFromD1(tables: D1ExportTables, now: number): MigrationObject[] {
  const objects: MigrationObject[] = [];
  const jobs = tables.sync_jobs ?? [];
  const runs = (tables.sync_runs ?? []).map(runDocumentFromRow);
  const activeLock = new Map<string, string>();

  for (const row of jobs) {
    const job = jobFromRow(row);
    push(objects, "jobs", jobKey(job.id), job);
    const until = num(row.lock_until);
    if (until > now) {
      const token = `migrated-${safeObjectId(job.id)}`;
      activeLock.set(job.id, token);
      push(objects, "locks", jobLockKey(job.id), {
        token, until, jobId: job.id,
      } satisfies JobLockDocument);
    }
  }

  const latestActive = new Map<string, RunDocument>();
  for (const run of runs) {
    if (!["queued", "running"].includes(run.status)) continue;
    const current = latestActive.get(run.jobId);
    if (!current || run.startedAt > current.startedAt || (run.startedAt === current.startedAt && run.id > current.id)) {
      latestActive.set(run.jobId, run);
    }
  }
  for (const [jobId, token] of activeLock) {
    const run = latestActive.get(jobId);
    if (run) run.lockToken = token;
  }

  for (const row of tables.sync_runs ?? []) {
    const doc = runs.find(run => run.id === String(row.id))!;
    push(objects, "runs", runKey(doc.id), doc);
    const stats = statsFromRow(row);
    if (Object.values(stats).some(value => value !== 0)) {
      const event: StatsEvent = {
        id: syntheticStatsId(doc.id),
        ...stats,
        at: num(row.updated_at, doc.startedAt),
        synthetic: true,
      };
      push(objects, "stats", statsKey(doc.id, event.id), event);
    }
  }

  for (const row of tables.transfer_items ?? []) {
    const item = itemFromRow(row);
    push(objects, "items", itemKey(item.runId, item.id), item);
  }
  for (const row of tables.sync_snapshots ?? []) {
    const snapshot = snapshotFromRow(row);
    push(objects, "snapshots", snapshotKey(snapshot.jobId, snapshot.sourcePath), snapshot);
  }
  for (const row of tables.file_events ?? []) {
    const payload = JSON.parse(String(row.payload || "{}")) as FileEvent;
    const stored: StoredFileEvent = {
      ...payload,
      id: String(row.id || payload.id),
      idempotencyKey: String(row.idempotency_key || payload.idempotencyKey),
      status: String(row.status || payload.status) as FileEvent["status"],
      createdAt: num(row.created_at, payload.createdAt),
      retryAt: num(row.retry_at),
    };
    push(objects, "events", eventKey(stored.id), stored);
    push(objects, "eventIdem", eventIdemKey(stored.idempotencyKey), {
      eventId: stored.id,
      idempotencyKey: stored.idempotencyKey,
    } satisfies IdemPointer);
  }
  for (const row of tables.file_event_deliveries ?? []) {
    const delivery: DeliveryDocument = {
      eventId: String(row.event_id),
      jobId: String(row.job_id),
      runId: String(row.run_id),
    };
    push(objects, "deliveries", deliveryKey(delivery.eventId, delivery.jobId), delivery);
  }
  for (const row of tables.file_event_outbox ?? []) {
    const doc: OutboxDocument = {
      id: String(row.id),
      payload: String(row.payload ?? ""),
      committed: num(row.committed),
      retryAt: num(row.retry_at),
    };
    push(objects, "outbox", outboxKey(doc.id), doc);
  }
  for (const row of tables.system_write_log ?? []) {
    const doc: WriteLogDocument = {
      id: String(row.id),
      bucketName: String(row.bucket_name || ""),
      path: String(row.path || ""),
      stage: String(row.stage || ""),
      payload: String(row.payload ?? ""),
      updatedAt: num(row.updated_at),
    };
    push(objects, "writeLog", writeLogKey(doc.id), doc);
  }
  for (const row of tables.sync_dead_letters ?? []) {
    const doc: DeadLetterDocument = {
      id: String(row.id),
      runId: row.run_id == null ? null : String(row.run_id),
      createdAt: num(row.created_at),
      replayRequestedAt: row.replay_requested_at == null ? null : num(row.replay_requested_at),
      replayClaimUntil: num(row.replay_claim_until),
      replayedAt: row.replayed_at == null ? null : num(row.replayed_at),
    };
    push(objects, "deadLetters", deadLetterKey(doc.id), doc);
  }
  for (const row of tables.autoclean_state ?? []) {
    if (row.last_run_at == null || !Number.isFinite(num(row.last_run_at))) continue;
    const state: AutocleanStateDocument = { lastRunAt: num(row.last_run_at) };
    push(objects, "autocleanState", autocleanStateKey(), state);
  }
  return objects;
}
