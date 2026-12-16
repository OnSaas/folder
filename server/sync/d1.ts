import type {
  SyncJob,
  SyncRun,
  SyncRunPhase,
  SyncSnapshot,
  SyncSchedule,
  SyncStopRequest,
  TransferItem,
} from "../storage/types";
import {
  SyncRunVersionConflictError,
  type SyncStatsDelta,
  type SyncStore,
} from "./store";

export type D1Result<T = Record<string, unknown>> = {
  results?: T[];
  success?: boolean;
  meta?: { changes?: number; last_row_id?: number };
  error?: string;
};

export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
};

export type D1Database = {
  prepare(query: string): D1Statement;
  exec(query: string): Promise<unknown>;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
};

function num(value: unknown, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function int(df: boolean | undefined) {
  return df ? 1 : 0;
}

function bool(value: unknown) {
  return num(value) === 1;
}

function jsonArray(value: unknown, fallback: string[] = []): string[] {
  try {
    const parsed = JSON.parse(String(value ?? ""));
    return Array.isArray(parsed) ? parsed.map(String) : fallback;
  } catch {
    return fallback;
  }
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

function jobFromRow(row: Record<string, unknown>): SyncJob {
  return {
    schemaVersion: 1 as SyncJob["schemaVersion"],
    id: String(row.id),
    name: String(row.name || ""),
    enabled: bool(row.enabled),
    sourceStorageId: String(row.source_storage_id || "primary"),
    sourcePrefix: String(row.source_prefix || ""),
    sourceFolders: row.source_folders == null ? undefined : JSON.parse(String(row.source_folders)),
    targetStorageId: String(row.target_storage_id || ""),
    targetPrefix: String(row.target_prefix || ""),
    mode: (String(row.mode || "incremental") as SyncJob["mode"]),
    deletePolicy: (String(row.delete_policy || "keep") as SyncJob["deletePolicy"]),
    conflict: (String(row.conflict || "newer") as SyncJob["conflict"]),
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
    lastSuccessStartedAt:
      row.last_success_at == null ? undefined : num(row.last_success_at),
    failedPaths: jsonArray(row.failed_paths),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function runFromRow(row: Record<string, unknown>): SyncRun {
  return {
    schemaVersion: 1 as SyncRun["schemaVersion"],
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
    stats: {
      scanned: num(row.scanned),
      copied: num(row.copied),
      skipped: num(row.skipped),
      deleted: num(row.deleted),
      failed: num(row.failed),
      bytes: num(row.bytes),
    },
    errors: row.error == null ? [] : [{ path: "", message: String(row.error) }],
  };
}

function itemFromRow(row: Record<string, unknown>): TransferItem {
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

function snapshotFromRow(row: Record<string, unknown>): SyncSnapshot {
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

export class D1SyncStore implements SyncStore {
  constructor(
    readonly db: D1Database,
    private readonly lease?: { runId: string; token: string },
  ) {}

  withLease(runId: string, token: string) {
    return new D1SyncStore(this.db, { runId, token });
  }

  private async rows<T = Record<string, unknown>>(query: string, ...params: unknown[]) {
    const stmt = params.length ? this.db.prepare(query).bind(...params) : this.db.prepare(query);
    const result = await stmt.all<T>();
    return result.results || [];
  }

  private async run(query: string, ...params: unknown[]) {
    const stmt = params.length ? this.db.prepare(query).bind(...params) : this.db.prepare(query);
    if (!this.lease) return stmt.run();
    // Batch rolls back the mutation when the claim is expired or superseded.
    const guard = this.db.prepare(`SELECT CASE WHEN EXISTS (
      SELECT 1 FROM sync_runs WHERE id = ? AND worker_token = ? AND worker_until >
        CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
    ) THEN 1 ELSE json('expired sync worker lease') END`)
      .bind(this.lease.runId, this.lease.token);
    const [, result] = await this.db.batch([guard, stmt]);
    if (!result?.success) throw new Error("Sync worker state commit failed");
    return result;
  }

  async assertWorkerLease() {
    if (this.lease) await this.run("SELECT 1");
  }

  async listJobs() {
    const rows = await this.rows("SELECT * FROM sync_jobs ORDER BY created_at ASC");
    return rows.map(jobFromRow);
  }

  async getJob(id: string) {
    const rows = await this.rows("SELECT * FROM sync_jobs WHERE id = ?", id);
    return rows.length ? jobFromRow(rows[0]!) : null;
  }

  async saveJob(job: SyncJob) {
    const schedule = job.schedule;
    await this.run(
      `INSERT INTO sync_jobs (
        id, name, enabled, source_storage_id, source_prefix, target_storage_id,
        target_prefix, mode, schedule_kind, schedule_every_minutes, schedule_expr,
        schedule_tz, includes, excludes, conflict, delete_policy, mirror_deletes,
        delete_threshold, delete_source, retries, event_trigger, weekly_full_verify,
        next_run_at, last_run_at, last_success_at, paused_reason, failed_paths,
        created_at, updated_at, source_folders
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,
        enabled=excluded.enabled,
        source_storage_id=excluded.source_storage_id,
        source_prefix=excluded.source_prefix,
        source_folders=excluded.source_folders,
        target_storage_id=excluded.target_storage_id,
        target_prefix=excluded.target_prefix,
        mode=excluded.mode,
        schedule_kind=excluded.schedule_kind,
        schedule_every_minutes=excluded.schedule_every_minutes,
        schedule_expr=excluded.schedule_expr,
        schedule_tz=excluded.schedule_tz,
        includes=excluded.includes,
        excludes=excluded.excludes,
        conflict=excluded.conflict,
        delete_policy=excluded.delete_policy,
        mirror_deletes=excluded.mirror_deletes,
        delete_threshold=excluded.delete_threshold,
        delete_source=excluded.delete_source,
        retries=excluded.retries,
        event_trigger=excluded.event_trigger,
        weekly_full_verify=excluded.weekly_full_verify,
        next_run_at=excluded.next_run_at,
        last_run_at=excluded.last_run_at,
        last_success_at=excluded.last_success_at,
        paused_reason=excluded.paused_reason,
        failed_paths=excluded.failed_paths,
        updated_at=excluded.updated_at`,
      job.id,
      job.name,
      int(job.enabled),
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
      int(job.mirrorDeletes ?? false),
      job.deleteThreshold ?? 100,
      int(job.deleteSource ?? false),
      job.retries ?? 3,
      int(job.eventTrigger ?? false),
      int(job.weeklyFullVerify ?? false),
      job.nextRunAt ?? null,
      job.lastRunAt ?? null,
      job.lastSuccessStartedAt ?? null,
      job.pausedReason ?? null,
      JSON.stringify(job.failedPaths || []),
      job.createdAt,
      job.updatedAt,
      job.sourceFolders?.length ? JSON.stringify(job.sourceFolders) : null
    );
    return job;
  }

  async deleteJob(id: string) {
    await this.run("DELETE FROM sync_jobs WHERE id = ?", id);
    await this.run("DELETE FROM sync_runs WHERE job_id = ?", id);
    await this.run("DELETE FROM transfer_items WHERE job_id = ?", id);
    await this.run("DELETE FROM sync_snapshots WHERE job_id = ?", id);
  }

  async listDueJobs(now: number) {
    const rows = await this.rows(
      `SELECT * FROM sync_jobs
       WHERE enabled = 1 AND paused_reason IS NULL AND schedule_kind != 'manual'
         AND next_run_at IS NOT NULL AND next_run_at <= ?
       ORDER BY next_run_at ASC`,
      now
    );
    return rows.map(jobFromRow);
  }

  async countEnabledJobs() {
    const rows = await this.rows<{ total: number }>(
      "SELECT COUNT(*) AS total FROM sync_jobs WHERE enabled = 1"
    );
    return num(rows[0]?.total);
  }

  async tryLockJob(id: string, until: number, now: number) {
    const result = await this.run(
      "UPDATE sync_jobs SET lock_until = ? WHERE id = ? AND lock_until < ?",
      until,
      id,
      now
    );
    return (result.meta?.changes ?? 0) > 0;
  }

  async unlockJob(id: string, _now?: number) {
    await this.run("UPDATE sync_jobs SET lock_until = 0 WHERE id = ?", id);
  }

  async renewRunLease(runId: string, jobId: string, until: number) {
    const result = await this.run(
      `UPDATE sync_jobs SET lock_until = MAX(lock_until, ?) WHERE id = ?
       AND ? = (SELECT id FROM sync_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC LIMIT 1)
       AND EXISTS (SELECT 1 FROM sync_runs WHERE id = ? AND status IN ('queued', 'running'))`,
      until, jobId, runId, jobId, runId
    );
    return Boolean(result.meta?.changes);
  }

  async getRun(id: string) {
    const rows = await this.rows("SELECT * FROM sync_runs WHERE id = ?", id);
    return rows.length ? runFromRow(rows[0]!) : null;
  }

  async getActiveRun(jobId: string) {
    const rows = await this.rows(
      `SELECT * FROM sync_runs WHERE job_id = ? AND status IN ('queued', 'running')
       ORDER BY started_at DESC, id DESC LIMIT 1`,
      jobId
    );
    return rows.length ? runFromRow(rows[0]!) : null;
  }

  async listRecentRuns(limit: number, syncOnly = false) {
    const rows = await this.rows(
      `SELECT * FROM sync_runs ${syncOnly ? "WHERE trigger != 'immediate'" : ""}
       ORDER BY (status IN ('running', 'queued')) DESC, started_at DESC LIMIT ?`,
      limit
    );
    return rows.map(runFromRow);
  }

  async listRuns(jobId: string, limit = 30) {
    const rows = await this.rows(
      "SELECT * FROM sync_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT ?",
      jobId,
      limit
    );
    return rows.map(runFromRow);
  }

  private runStatement(run: SyncRun) {
    const expectedVersion = run.version ?? 0;
    const nextVersion = expectedVersion + 1;
    const query = `INSERT INTO sync_runs (
        id, job_id, trigger, mode, status, phase, started_at, finished_at,
        lease_until, cursor, scanned, copied, skipped, deleted, failed, bytes,
        error, created_at, updated_at, job_configuration, version
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,
        (SELECT config FROM sync_job_configurations WHERE id = ?), ?)
      ON CONFLICT(id) DO UPDATE SET
        job_id=excluded.job_id,
        trigger=excluded.trigger,
        mode=excluded.mode,
        status=excluded.status,
        phase=excluded.phase,
        started_at=excluded.started_at,
        finished_at=excluded.finished_at,
        lease_until=excluded.lease_until,
        cursor=excluded.cursor,
        error=excluded.error,
        updated_at=excluded.updated_at,
        version=sync_runs.version + 1
      WHERE sync_runs.version = ?`;
    const params = [
      run.id,
      run.jobId,
      run.trigger,
      run.mode,
      run.status,
      run.phase || "scan",
      run.startedAt,
      run.finishedAt ?? null,
      run.leaseUntil ?? 0,
      run.cursor ?? null,
      run.stats.scanned,
      run.stats.copied,
      run.stats.skipped,
      run.stats.deleted,
      run.stats.failed,
      run.stats.bytes,
      run.errors.length ? run.errors[run.errors.length - 1]?.message ?? null : null,
      run.startedAt,
      Date.now(),
      run.jobId,
      nextVersion,
      expectedVersion,
    ];
    return { query, params, nextVersion };
  }

  async saveRun(run: SyncRun) {
    const { query, params, nextVersion } = this.runStatement(run);
    const result = await this.run(query, ...params);
    if (!(result.meta?.changes ?? 0)) throw new SyncRunVersionConflictError();
    run.version = nextVersion;
    return run;
  }

  async incrementRunStats(id: string, delta: SyncStatsDelta) {
    const result = await this.run(
      `UPDATE sync_runs SET scanned = scanned + ?, copied = copied + ?,
        skipped = skipped + ?, deleted = deleted + ?, failed = failed + ?,
        bytes = bytes + ?, updated_at = ?
       WHERE id = ?`,
      delta.scanned ?? 0,
      delta.copied ?? 0,
      delta.skipped ?? 0,
      delta.deleted ?? 0,
      delta.failed ?? 0,
      delta.bytes ?? 0,
      Date.now(),
      id
    );
    if (!(result.meta?.changes ?? 0)) return null;
    const rows = await this.rows<{
      scanned: number;
      copied: number;
      skipped: number;
      deleted: number;
      failed: number;
      bytes: number;
    }>("SELECT scanned, copied, skipped, deleted, failed, bytes FROM sync_runs WHERE id = ?", id);
    if (!rows.length) return null;
    const row = rows[0]!;
    return {
      scanned: num(row.scanned),
      copied: num(row.copied),
      skipped: num(row.skipped),
      deleted: num(row.deleted),
      failed: num(row.failed),
      bytes: num(row.bytes),
    };
  }

  async acceptEventRun(eventId: string, run: SyncRun) {
    const { query, params, nextVersion } = this.runStatement(run);
    // The unique delivery insert must fail on duplicates so D1 rolls back
    // the run insert as part of the same transaction.
    try {
      await this.db.batch([
        this.db.prepare(query).bind(...params),
        this.db.prepare(`INSERT INTO file_event_deliveries (event_id, job_id, run_id)
          VALUES (?, ?, ?)`).bind(eventId, run.jobId, run.id),
      ]);
      run.version = nextVersion;
      return true;
    } catch (error) {
      const delivery = await this.db.prepare(`SELECT run_id FROM file_event_deliveries
        WHERE event_id = ? AND job_id = ?`).bind(eventId, run.jobId).first();
      if (delivery) return false;
      throw error;
    }
  }

  async beginImmediateCompletion(id: string) {
    const result = await this.run(
      `UPDATE sync_runs SET phase = 'cleanup' WHERE id = ? AND trigger = 'immediate'
       AND phase = 'transfer' AND status = 'running' AND stop_requested IS NULL`,
      id
    );
    return Boolean(result.meta?.changes);
  }

  async requestStop(id: string, operation: SyncStopRequest) {
    const result = await this.run(
      `UPDATE sync_runs SET stop_requested = ? WHERE id = ? AND status IN ('queued', 'running')
       AND (trigger != 'immediate' OR (phase = 'transfer' AND ? = 'cancel'))`,
      operation, id, operation
    );
    return Boolean(result.meta?.changes);
  }

  async setCurrentPath(id: string, path: string | null) {
    await this.run("UPDATE sync_runs SET current_path = ? WHERE id = ?", path, id);
  }

  async tryClaimRun(id: string, token: string, now: number, until: number) {
    const result = await this.run(
      `UPDATE sync_runs SET worker_token = ?, worker_until = ?
       WHERE id = ? AND worker_until <= ? AND status IN ('queued', 'running')`,
      token, until, id, now
    );
    return Boolean(result.meta?.changes);
  }

  async releaseRun(id: string, token: string) {
    await this.run("UPDATE sync_runs SET worker_token = NULL, worker_until = 0 WHERE id = ? AND worker_token = ?", id, token);
  }

  async getItem(id: string) {
    const rows = await this.rows("SELECT * FROM transfer_items WHERE id = ?", id);
    return rows.length ? itemFromRow(rows[0]!) : null;
  }

  async listItems(runId: string, status?: TransferItem["status"]) {
    const rows = status
      ? await this.rows(
          "SELECT * FROM transfer_items WHERE run_id = ? AND status = ? ORDER BY source_path ASC",
          runId,
          status
        )
      : await this.rows(
          "SELECT * FROM transfer_items WHERE run_id = ? ORDER BY source_path ASC",
          runId
        );
    return rows.map(itemFromRow);
  }

  async upsertItems(items: TransferItem[]) {
    for (const item of items) {
      const insert = await this.run(
        `INSERT INTO transfer_items (
          id, run_id, job_id, source_path, target_path, op, status, size,
          source_version, target_version, attempts, next_attempt_at, error,
          created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO NOTHING`,
        item.id,
        item.runId,
        item.jobId,
        item.sourcePath,
        item.targetPath,
        item.op,
        item.status,
        item.size,
        item.sourceVersion,
        item.targetVersion ?? null,
        item.attempts,
        item.nextAttemptAt ?? null,
        item.error ?? null,
        item.createdAt,
        item.updatedAt
      );
      if ((insert.meta?.changes ?? 0) === 0) {
        await this.run(
          `UPDATE transfer_items
           SET target_path = ?, updated_at = ?
           WHERE id = ? AND status != 'done'`,
          item.targetPath,
          item.updatedAt,
          item.id
        );
      }
    }
  }

  async updateItem(item: TransferItem) {
    await this.run(
      `UPDATE transfer_items
       SET status = ?, target_path = ?, target_version = ?, attempts = ?,
           next_attempt_at = ?, error = ?, updated_at = ?
       WHERE id = ?`,
      item.status,
      item.targetPath,
      item.targetVersion ?? null,
      item.attempts,
      item.nextAttemptAt ?? null,
      item.error ?? null,
      item.updatedAt,
      item.id
    );
  }

  async getSnapshot(jobId: string, sourcePath: string) {
    const rows = await this.rows(
      "SELECT * FROM sync_snapshots WHERE job_id = ? AND source_path = ?",
      jobId,
      sourcePath
    );
    return rows.length ? snapshotFromRow(rows[0]!) : null;
  }

  async listSnapshots(jobId: string) {
    const rows = await this.rows(
      "SELECT * FROM sync_snapshots WHERE job_id = ? ORDER BY synced_at DESC",
      jobId
    );
    return rows.map(snapshotFromRow);
  }

  async deleteSnapshot(jobId: string, sourcePath: string) {
    await this.run("DELETE FROM sync_snapshots WHERE job_id = ? AND source_path = ?", jobId, sourcePath);
  }

  async saveSnapshot(snapshot: SyncSnapshot) {
    await this.run(
      `INSERT INTO sync_snapshots (job_id, source_path, target_path, version, size, synced_at, target_version)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(job_id, source_path) DO UPDATE SET
         target_path=excluded.target_path,
         version=excluded.version,
         size=excluded.size,
         synced_at=excluded.synced_at,
         target_version=excluded.target_version`,
      snapshot.jobId,
      snapshot.sourcePath,
      snapshot.targetPath,
      snapshot.version,
      snapshot.size,
      snapshot.syncedAt,
      snapshot.targetVersion ?? null
    );
  }
}
