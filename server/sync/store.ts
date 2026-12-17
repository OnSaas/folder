import type {
  SyncJob,
  SyncRun,
  SyncSnapshot,
  SyncStopRequest,
  TransferItem,
} from "../storage/types";

export type SyncRunSummary = Pick<SyncRun, "id" | "jobId" | "trigger" | "status" | "startedAt">;

export type SyncRunState = Pick<SyncRun, "id" | "trigger" | "status" | "phase" | "stopRequested">;
export type PendingSyncItem = Pick<TransferItem, "id" | "sourcePath" | "nextAttemptAt">;

export type PendingBatch = { items: PendingSyncItem[]; nextAt?: number };

export type SyncStatsDelta = Partial<SyncRun["stats"]>;

export type DeleteRunResult = "deleted" | "not-found" | "active";
export type ClearResult = { deleted: number; kept: number };

export class SyncRunVersionConflictError extends Error {
  statusCode = 409;
  status = 409;

  constructor() {
    super("Sync run state changed concurrently");
    this.name = "SyncRunVersionConflictError";
  }
}

export type SyncStore = {
  listJobs(): Promise<SyncJob[]>;
  getJob(id: string): Promise<SyncJob | null>;
  saveJob(job: SyncJob): Promise<SyncJob>;
  deleteJob(id: string): Promise<void>;
  listDueJobs(now: number): Promise<SyncJob[]>;
  countEnabledJobs(): Promise<number>;
  tryLockJob(id: string, until: number, now: number, checkJob?: boolean): Promise<boolean>;
  unlockJob(id: string, now?: number, runId?: string): Promise<void>;
  renewRunLease(runId: string, jobId: string, until: number): Promise<boolean>;

  getRunState(id: string): Promise<SyncRunState | null>;
  getRun(id: string): Promise<SyncRun | null>;
  getActiveRun(jobId: string): Promise<SyncRun | null>;
  listRecentRunSummaries(limit: number, syncOnly?: boolean): Promise<SyncRunSummary[]>;
  listRecentRuns(limit: number, syncOnly?: boolean): Promise<SyncRun[]>;
  listRuns(jobId: string, limit?: number): Promise<SyncRun[]>;
  saveRun(run: SyncRun): Promise<SyncRun>;
  incrementRunStats(id: string, delta: SyncStatsDelta): Promise<SyncRun["stats"] | null>;
  beginImmediateCompletion(id: string): Promise<boolean>;
  requestStop(id: string, operation: SyncStopRequest): Promise<boolean>;
  setCurrentPath(id: string, path: string | null): Promise<void>;
  tryClaimRun(id: string, token: string, now: number, until: number): Promise<boolean>;
  releaseRun(id: string, token: string): Promise<void>;
  deleteRun(id: string): Promise<DeleteRunResult>;
  deleteFinishedRuns(): Promise<ClearResult>;

  getItem(id: string, runId?: string): Promise<TransferItem | null>;
  listItems(runId: string, status?: TransferItem["status"]): Promise<TransferItem[]>;
  listPendingItems(runId: string): Promise<PendingSyncItem[]>;
  pendingBatch(runId: string, limit: number, now: number, after?: string): Promise<PendingBatch>;
  upsertItems(items: TransferItem[]): Promise<void>;
  updateItem(item: TransferItem): Promise<void>;

  getSnapshot(jobId: string, sourcePath: string): Promise<SyncSnapshot | null>;
  listSnapshots(jobId: string): Promise<SyncSnapshot[]>;
  saveSnapshot(snapshot: SyncSnapshot): Promise<void>;
  deleteSnapshot(jobId: string, sourcePath: string): Promise<void>;
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemorySyncStore implements SyncStore {
  jobs = new Map<string, SyncJob>();
  runs = new Map<string, SyncRun>();
  items = new Map<string, TransferItem>();
  snapshots = new Map<string, SyncSnapshot>();
  locks = new Map<string, number>();
  workers = new Map<string, { token: string; until: number }>();

  async listJobs() {
    return [...this.jobs.values()].map(clone).sort((a, b) => a.createdAt - b.createdAt);
  }

  async getJob(id: string) {
    const job = this.jobs.get(id);
    return job ? clone(job) : null;
  }

  async saveJob(job: SyncJob) {
    this.jobs.set(job.id, clone(job));
    return clone(job);
  }

  async deleteJob(id: string) {
    this.jobs.delete(id);
    this.locks.delete(id);
    for (const [runId, run] of this.runs) {
      if (run.jobId === id) this.runs.delete(runId);
    }
    for (const [itemId, item] of this.items) {
      if (item.jobId === id) this.items.delete(itemId);
    }
    for (const [key, snapshot] of this.snapshots) {
      if (snapshot.jobId === id) this.snapshots.delete(key);
    }
  }

  async listDueJobs(now: number) {
    return [...this.jobs.values()]
      .filter((job) => job.enabled && !job.pausedReason)
      .filter((job) => (job.nextRunAt ?? 0) <= now)
      .filter((job) => job.schedule.kind !== "manual")
      .map(clone)
      .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));
  }

  async countEnabledJobs() {
    return [...this.jobs.values()].filter((job) => job.enabled && !job.deletedAt).length;
  }

  async tryLockJob(id: string, until: number, now: number) {
    const current = this.locks.get(id) ?? 0;
    if (current > now) return false;
    this.locks.set(id, until);
    return true;
  }

  async unlockJob(id: string) {
    this.locks.delete(id);
  }

  async renewRunLease(runId: string, jobId: string, until: number) {
    const [latest] = await this.listRuns(jobId, 1);
    if (latest?.id !== runId || !["running", "queued"].includes(latest.status)) return false;
    this.locks.set(jobId, Math.max(until, this.locks.get(jobId) || 0));
    return true;
  }

  async getRunState(id: string) {
    return this.getRun(id);
  }

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? clone(run) : null;
  }

  async getActiveRun(jobId: string) {
    const active = [...this.runs.values()]
      .filter((run) => run.jobId === jobId && ["queued", "running"].includes(run.status))
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    return active ? clone(active) : null;
  }

  async listRecentRunSummaries(limit: number, syncOnly = false) {
    return this.listRecentRuns(limit, syncOnly);
  }

  async listRecentRuns(limit: number, syncOnly = false) {
    return [...this.runs.values()]
      .filter(run => !syncOnly || run.trigger !== "immediate")
      .sort((a, b) => b.startedAt - a.startedAt).slice(0, limit).map(clone);
  }

  async listRuns(jobId: string, limit = 30) {
    return [...this.runs.values()]
      .filter((run) => run.jobId === jobId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map(clone);
  }

  async saveRun(run: SyncRun) {
    const previous = this.runs.get(run.id);
    const expected = run.version ?? 0;
    if (previous && (previous.version ?? 0) !== expected) {
      throw new SyncRunVersionConflictError();
    }
    const next = clone({
      ...run,
      version: expected + 1,
      stats: previous ? clone(previous.stats) : clone(run.stats),
      stopRequested: previous?.stopRequested,
      currentPath: previous?.currentPath ?? run.currentPath,
    });
    this.runs.set(run.id, next);
    run.version = next.version;
    run.stats = clone(next.stats);
    return run;
  }

  async incrementRunStats(id: string, delta: SyncStatsDelta) {
    const run = this.runs.get(id);
    if (!run) return null;
    run.stats = {
      scanned: run.stats.scanned + (delta.scanned ?? 0),
      copied: run.stats.copied + (delta.copied ?? 0),
      skipped: run.stats.skipped + (delta.skipped ?? 0),
      deleted: run.stats.deleted + (delta.deleted ?? 0),
      failed: run.stats.failed + (delta.failed ?? 0),
      bytes: run.stats.bytes + (delta.bytes ?? 0),
      totalFiles: (run.stats.totalFiles ?? 0) + (delta.totalFiles ?? 0),
      totalBytes: (run.stats.totalBytes ?? 0) + (delta.totalBytes ?? 0),
    };
    return clone(run.stats);
  }

  async beginImmediateCompletion(id: string) {
    const run = this.runs.get(id);
    if (run?.trigger !== "immediate" || run.status !== "running" || run.phase !== "transfer" || run.stopRequested) {
      return false;
    }
    run.phase = "cleanup";
    return true;
  }

  async requestStop(id: string, operation: SyncStopRequest) {
    const run = this.runs.get(id);
    if (!run || !["running", "queued"].includes(run.status)) return false;
    if (run.trigger === "immediate" && (operation !== "cancel" || run.phase !== "transfer")) return false;
    run.stopRequested = operation;
    return true;
  }

  async setCurrentPath(id: string, path: string | null) {
    const run = this.runs.get(id);
    if (run) run.currentPath = path ?? undefined;
  }

  async tryClaimRun(id: string, token: string, now: number, until: number) {
    if ((this.workers.get(id)?.until || 0) > now) return false;
    this.workers.set(id, { token, until });
    return true;
  }

  async releaseRun(id: string, token: string) {
    if (this.workers.get(id)?.token === token) this.workers.delete(id);
  }

  async deleteRun(id: string): Promise<DeleteRunResult> {
    const run = this.runs.get(id);
    if (!run) return "not-found";
    if (run.status === "queued" || run.status === "running") return "active";
    this.runs.delete(id);
    for (const [itemId, item] of this.items) {
      if (item.runId === id) this.items.delete(itemId);
    }
    this.workers.delete(id);
    return "deleted";
  }

  async deleteFinishedRuns(): Promise<ClearResult> {
    let deleted = 0;
    let kept = 0;
    for (const run of [...this.runs.values()]) {
      if (run.status === "queued" || run.status === "running") {
        kept += 1;
        continue;
      }
      await this.deleteRun(run.id);
      deleted += 1;
    }
    return { deleted, kept };
  }

  async getItem(id: string, runId?: string) {
    const item = this.items.get(id);
    return item && (runId === undefined || item.runId === runId) ? clone(item) : null;
  }

  async listItems(runId: string, status?: TransferItem["status"]) {
    return [...this.items.values()]
      .filter((item) => item.runId === runId)
      .filter((item) => !status || item.status === status)
      .sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))
      .map(clone);
  }

  async listPendingItems(runId: string) {
    return this.listItems(runId, "pending");
  }

  async pendingBatch(runId: string, limit: number, now: number, after?: string): Promise<PendingBatch> {
    const items: PendingSyncItem[] = [];
    let nextAt: number | undefined;
    for (const id of [...this.items.keys()].sort()) {
      if (after !== undefined && id <= after) continue;
      const item = this.items.get(id)!;
      if (item.runId !== runId || item.status !== "pending") continue;
      if ((item.nextAttemptAt ?? 0) <= now) items.push(clone(item));
      else nextAt = Math.min(nextAt ?? Infinity, item.nextAttemptAt!);
      if (items.length >= limit) break;
    }
    return { items, nextAt };
  }

  async upsertItems(items: TransferItem[]) {
    for (const item of items) {
      const existing = this.items.get(item.id);
      if (!existing || existing.status !== "done") {
        this.items.set(item.id, clone(item));
      }
    }
  }

  async updateItem(item: TransferItem) {
    this.items.set(item.id, clone(item));
  }

  private snapshotKey(jobId: string, sourcePath: string) {
    return `${jobId}\u0000${sourcePath}`;
  }

  async getSnapshot(jobId: string, sourcePath: string) {
    const snapshot = this.snapshots.get(this.snapshotKey(jobId, sourcePath));
    return snapshot ? clone(snapshot) : null;
  }

  async listSnapshots(jobId: string) {
    return [...this.snapshots.values()]
      .filter((snapshot) => snapshot.jobId === jobId)
      .map(clone);
  }

  async deleteSnapshot(jobId: string, sourcePath: string) {
    this.snapshots.delete(this.snapshotKey(jobId, sourcePath));
  }

  async saveSnapshot(snapshot: SyncSnapshot) {
    this.snapshots.set(this.snapshotKey(snapshot.jobId, snapshot.sourcePath), clone(snapshot));
  }
}
