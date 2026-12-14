import type {
  SyncJob,
  SyncRun,
  SyncSnapshot,
  TransferItem,
} from "../storage/types";

export type SyncStore = {
  listJobs(): Promise<SyncJob[]>;
  getJob(id: string): Promise<SyncJob | null>;
  saveJob(job: SyncJob): Promise<SyncJob>;
  deleteJob(id: string): Promise<void>;
  listDueJobs(now: number): Promise<SyncJob[]>;
  countEnabledJobs(): Promise<number>;
  tryLockJob(id: string, until: number, now: number): Promise<boolean>;
  unlockJob(id: string, now?: number): Promise<void>;

  getRun(id: string): Promise<SyncRun | null>;
  listRuns(jobId: string, limit?: number): Promise<SyncRun[]>;
  saveRun(run: SyncRun): Promise<SyncRun>;

  getItem(id: string): Promise<TransferItem | null>;
  listItems(runId: string, status?: TransferItem["status"]): Promise<TransferItem[]>;
  upsertItems(items: TransferItem[]): Promise<void>;
  updateItem(item: TransferItem): Promise<void>;

  getSnapshot(jobId: string, sourcePath: string): Promise<SyncSnapshot | null>;
  listSnapshots(jobId: string): Promise<SyncSnapshot[]>;
  saveSnapshot(snapshot: SyncSnapshot): Promise<void>;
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

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? clone(run) : null;
  }

  async listRuns(jobId: string, limit = 30) {
    return [...this.runs.values()]
      .filter((run) => run.jobId === jobId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map(clone);
  }

  async saveRun(run: SyncRun) {
    this.runs.set(run.id, clone(run));
    return clone(run);
  }

  async getItem(id: string) {
    const item = this.items.get(id);
    return item ? clone(item) : null;
  }

  async listItems(runId: string, status?: TransferItem["status"]) {
    return [...this.items.values()]
      .filter((item) => item.runId === runId)
      .filter((item) => !status || item.status === status)
      .sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))
      .map(clone);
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

  async saveSnapshot(snapshot: SyncSnapshot) {
    this.snapshots.set(this.snapshotKey(snapshot.jobId, snapshot.sourcePath), clone(snapshot));
  }
}
