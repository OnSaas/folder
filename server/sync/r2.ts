import type {
  SyncJob,
  SyncRun,
  SyncSnapshot,
  SyncStopRequest,
  TransferItem,
} from "../storage/types";
import {
  SyncRunVersionConflictError,
  type SyncStatsDelta,
  type SyncStore,
} from "./store";
import {
  type FolderBucket,
  listAll,
  mutateJson,
  pause,
  putJson,
  readJson,
} from "./r2-bucket";
import {
  ETAG_RETRY_LIMIT,
  type DeliveryDocument,
  type JobLockDocument,
  type RunDocument,
  type StatsEvent,
  deliveryKey,
  emptyStats,
  itemKey,
  itemsPrefix,
  jobConfiguration,
  jobKey,
  jobLockKey,
  runKey,
  runToSyncRun,
  safeObjectId,
  snapshotKey,
  snapshotsPrefix,
  statsKey,
  statsPrefix,
  sumStats,
  syntheticStatsId,
} from "./r2-layout";

const RUN_FILE = /^\.folder\/sync\/runs\/[^/]+\.json$/;

/** Empty folder scope is stored as an absent field, matching the old nullable column. */
function persistJob(job: SyncJob): SyncJob {
  const stored = { ...job };
  if (!stored.sourceFolders?.length) delete stored.sourceFolders;
  return stored;
}

function active(run: { status: string }) {
  return run.status === "queued" || run.status === "running";
}

export class R2SyncStore implements SyncStore {
  constructor(
    readonly bucket: FolderBucket,
    private readonly lease?: { runId: string; token: string },
    private readonly held: Map<string, string> = new Map(),
  ) {}

  withLease(runId: string, token: string) {
    return new R2SyncStore(this.bucket, { runId, token }, this.held);
  }

  async assertWorkerLease() {
    await this.guard();
  }

  private async guard() {
    if (!this.lease) return;
    const current = await readJson<RunDocument>(this.bucket, runKey(this.lease.runId));
    if (!current || current.value.workerToken !== this.lease.token || current.value.workerUntil <= Date.now()) {
      throw new Error("Sync worker state commit failed");
    }
  }

  private async runDocs(): Promise<RunDocument[]> {
    const objects = await listAll(this.bucket, ".folder/sync/runs/");
    const docs: RunDocument[] = [];
    for (const object of objects) {
      if (!object.key || !RUN_FILE.test(object.key)) continue;
      const doc = await readJson<RunDocument>(this.bucket, object.key);
      if (doc) docs.push(doc.value);
    }
    return docs;
  }

  private async hydrate(doc: RunDocument): Promise<SyncRun> {
    return runToSyncRun(doc, await this.statsFor(doc.id));
  }

  private async statsFor(runId: string) {
    const objects = await listAll(this.bucket, statsPrefix(runId));
    const events: StatsEvent[] = [];
    for (const object of objects) {
      if (!object.key?.endsWith(".json")) continue;
      const event = await readJson<StatsEvent>(this.bucket, object.key);
      if (event) events.push(event.value);
    }
    return sumStats(events);
  }

  private async keysContaining(fragment: string): Promise<string[]> {
    const objects = await listAll(this.bucket, ".folder/archive/");
    return objects.map(object => object.key || "").filter(key => key.includes(fragment));
  }

  async listJobs() {
    const objects = await listAll(this.bucket, ".folder/sync/jobs/");
    const jobs: SyncJob[] = [];
    for (const object of objects) {
      if (!object.key?.endsWith(".json")) continue;
      const job = await readJson<SyncJob>(this.bucket, object.key);
      if (job) jobs.push(job.value);
    }
    return jobs.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  async getJob(id: string) {
    return (await readJson<SyncJob>(this.bucket, jobKey(id)))?.value ?? null;
  }

  async saveJob(job: SyncJob) {
    await this.guard();
    const stored = persistJob(job);
    await mutateJson<SyncJob>(this.bucket, jobKey(job.id), current => ({
      create: !current,
      value: stored,
    }));
    return job;
  }

  async deleteJob(id: string) {
    await this.guard();
    const runs = (await this.runDocs()).filter(run => run.jobId === id);
    await this.bucket.delete(jobKey(id));
    await this.bucket.delete(jobLockKey(id));
    this.held.delete(id);
    for (const run of runs) {
      await this.bucket.delete(runKey(run.id));
      for (const object of await listAll(this.bucket, statsPrefix(run.id))) {
        if (object.key) await this.bucket.delete(object.key);
      }
      for (const object of await listAll(this.bucket, itemsPrefix(run.id))) {
        if (object.key) await this.bucket.delete(object.key);
      }
    }
    for (const object of await listAll(this.bucket, snapshotsPrefix(id))) {
      if (object.key) await this.bucket.delete(object.key);
    }
    const archived = [
      ...await this.keysContaining(`/sync/items/`),
      ...await this.keysContaining(`/sync/snapshots/${safeObjectId(id)}/`),
      ...await this.keysContaining(`/sync/runs/${safeObjectId(id)}`),
    ];
    for (const key of archived) {
      const item = key.includes("/sync/items/") ? await readJson<TransferItem>(this.bucket, key) : null;
      const belongs = key.includes(`/sync/runs/${safeObjectId(id)}`)
        || key.includes(`/sync/snapshots/${safeObjectId(id)}/`)
        || item?.value.jobId === id
        || runs.some(run => key.includes(`/sync/items/${safeObjectId(run.id)}/`));
      if (belongs) await this.bucket.delete(key);
    }
  }

  async listDueJobs(now: number) {
    return (await this.listJobs())
      .filter(job => job.enabled && !job.pausedReason && !job.deletedAt)
      .filter(job => job.schedule.kind !== "manual" && job.nextRunAt != null && job.nextRunAt <= now)
      .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));
  }

  async countEnabledJobs() {
    return (await this.listJobs()).filter(job => job.enabled && !job.deletedAt).length;
  }

  async tryLockJob(id: string, until: number, now: number) {
    await this.guard();
    if (!await this.getJob(id)) return false;
    for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
      const current = await readJson<JobLockDocument>(this.bucket, jobLockKey(id));
      if (current && !current.value.released && current.value.until > now) return false;
      const token = crypto.randomUUID();
      const written = await putJson(this.bucket, jobLockKey(id), {
        token, until, jobId: id,
      } satisfies JobLockDocument, current ? current.etag : "*");
      if (written) {
        this.held.set(id, token);
        return true;
      }
      if (attempt < ETAG_RETRY_LIMIT) await pause(attempt);
    }
    return false;
  }

  async unlockJob(id: string, _now?: number, runId?: string) {
    await this.guard();
    let token = this.held.get(id) ?? null;
    if (!token && runId) {
      token = (await readJson<RunDocument>(this.bucket, runKey(runId)))?.value.lockToken ?? null;
    }
    if (!token) return;
    const current = await readJson<JobLockDocument>(this.bucket, jobLockKey(id));
    if (!current || current.value.token !== token) return;
    const released = await putJson(this.bucket, jobLockKey(id), {
      ...current.value, until: 0, released: true,
    }, current.etag);
    if (!released) return;
    const again = await readJson<JobLockDocument>(this.bucket, jobLockKey(id));
    if (again?.value.token === token && again.value.released && again.etag === released) {
      await this.bucket.delete(jobLockKey(id));
    }
    if (this.held.get(id) === token) this.held.delete(id);
  }

  async renewRunLease(runId: string, jobId: string, until: number) {
    await this.guard();
    const runs = (await this.runDocs()).filter(run => run.jobId === jobId)
      .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
    const latest = runs[0];
    if (!latest || latest.id !== runId || !active(latest)) return false;
    for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
      const lock = await readJson<JobLockDocument>(this.bucket, jobLockKey(jobId));
      if (!lock) return false;
      if (latest.lockToken && lock.value.token !== latest.lockToken) return false;
      const nextUntil = Math.max(lock.value.until || 0, until);
      if (!lock.value.released && lock.value.until >= until) return true;
      const written = await putJson(this.bucket, jobLockKey(jobId), {
        ...lock.value, until: nextUntil, released: false,
      }, lock.etag);
      if (written) return true;
      if (attempt < ETAG_RETRY_LIMIT) await pause(attempt);
    }
    return false;
  }

  async getRun(id: string) {
    const doc = await readJson<RunDocument>(this.bucket, runKey(id));
    return doc ? this.hydrate(doc.value) : null;
  }

  async getActiveRun(jobId: string) {
    const runs = (await this.runDocs()).filter(run => run.jobId === jobId && active(run))
      .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
    return runs[0] ? this.hydrate(runs[0]) : null;
  }

  async listRecentRuns(limit: number, syncOnly = false) {
    const runs = (await this.runDocs())
      .filter(run => !syncOnly || run.trigger !== "immediate")
      .sort((a, b) => Number(active(b)) - Number(active(a)) || b.startedAt - a.startedAt || b.id.localeCompare(a.id))
      .slice(0, limit);
    return Promise.all(runs.map(run => this.hydrate(run)));
  }

  async listRuns(jobId: string, limit = 30) {
    const runs = (await this.runDocs()).filter(run => run.jobId === jobId)
      .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id))
      .slice(0, limit);
    return Promise.all(runs.map(run => this.hydrate(run)));
  }

  async saveRun(run: SyncRun) {
    await this.guard();
    const key = runKey(run.id);
    const expected = run.version ?? 0;
    for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
      const current = await readJson<RunDocument>(this.bucket, key);
      if (current && current.value.version !== expected) throw new SyncRunVersionConflictError();
      const next = current
        ? this.replaceRun(current.value, run, expected + 1)
        : await this.createRun(run, expected + 1);
      const written = await putJson(this.bucket, key, next, current ? current.etag : "*");
      if (!written) {
        if (attempt === ETAG_RETRY_LIMIT) throw new SyncRunVersionConflictError();
        await pause(attempt);
        continue;
      }
      if (!current) await this.seedStats(run);
      run.version = next.version;
      run.stats = await this.statsFor(run.id);
      run.stopRequested = next.stopRequested;
      run.currentPath = next.currentPath;
      return run;
    }
    throw new SyncRunVersionConflictError();
  }

  private replaceRun(previous: RunDocument, run: SyncRun, version: number): RunDocument {
    return {
      ...previous,
      jobId: run.jobId,
      trigger: run.trigger,
      mode: run.mode,
      status: run.status,
      phase: run.phase || previous.phase || "scan",
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      leaseUntil: run.leaseUntil ?? previous.leaseUntil ?? 0,
      cursor: run.cursor,
      errors: run.errors ?? [],
      version,
      lockToken: previous.lockToken ?? this.held.get(run.jobId) ?? null,
    };
  }

  private async createRun(run: SyncRun, version: number): Promise<RunDocument> {
    const job = await this.getJob(run.jobId);
    return {
      schemaVersion: 1,
      id: run.id,
      jobId: run.jobId,
      trigger: run.trigger,
      mode: run.mode,
      status: run.status,
      phase: run.phase || "scan",
      version,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      leaseUntil: run.leaseUntil ?? 0,
      cursor: run.cursor,
      errors: run.errors ?? [],
      jobConfiguration: job ? jobConfiguration(job) : null,
      workerToken: null,
      workerUntil: 0,
      lockToken: this.held.get(run.jobId) ?? null,
    };
  }

  private async seedStats(run: SyncRun) {
    const stats = run.stats ?? emptyStats();
    if (!Object.values(stats).some(value => value !== 0)) return;
    const id = syntheticStatsId(run.id);
    await putJson(this.bucket, statsKey(run.id, id), {
      id, ...stats, at: Date.now(), synthetic: true,
    } satisfies StatsEvent, "*");
  }

  async incrementRunStats(id: string, delta: SyncStatsDelta) {
    await this.guard();
    if (!await readJson(this.bucket, runKey(id))) return null;
    for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
      const eventId = `st_${crypto.randomUUID()}`;
      const event: StatsEvent = {
        id: eventId,
        scanned: delta.scanned ?? 0,
        copied: delta.copied ?? 0,
        skipped: delta.skipped ?? 0,
        deleted: delta.deleted ?? 0,
        failed: delta.failed ?? 0,
        bytes: delta.bytes ?? 0,
        at: Date.now(),
      };
      const written = await putJson(this.bucket, statsKey(id, eventId), event, "*");
      if (written) return this.statsFor(id);
      await pause(attempt);
    }
    throw new SyncRunVersionConflictError();
  }

  async acceptEventRun(eventId: string, run: SyncRun) {
    await this.guard();
    const key = deliveryKey(eventId, run.jobId);
    if (await readJson<DeliveryDocument>(this.bucket, key)) return false;
    try {
      await this.saveRun(run);
    } catch (error) {
      if (await readJson(this.bucket, key)) return false;
      throw error;
    }
    const delivery: DeliveryDocument = { eventId, jobId: run.jobId, runId: run.id };
    const written = await putJson(this.bucket, key, delivery, "*");
    if (written) return true;
    const winner = await readJson<DeliveryDocument>(this.bucket, key);
    if (winner?.value.runId !== run.id) await this.bucket.delete(runKey(run.id));
    return false;
  }

  async beginImmediateCompletion(id: string) {
    await this.guard();
    const result = await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || run.trigger !== "immediate" || run.phase !== "transfer" || run.status !== "running" || run.stopRequested) {
        return "skip";
      }
      return { create: false, value: { ...run, phase: "cleanup" } };
    });
    return result === "ok";
  }

  async requestStop(id: string, operation: SyncStopRequest) {
    await this.guard();
    const result = await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || !active(run)) return "skip";
      if (run.trigger === "immediate" && !(run.phase === "transfer" && operation === "cancel")) return "skip";
      return { create: false, value: { ...run, stopRequested: operation } };
    });
    return result === "ok";
  }

  async setCurrentPath(id: string, path: string | null) {
    await this.guard();
    await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      if (!current) return "skip";
      const next = { ...current.value };
      if (path) next.currentPath = path;
      else delete next.currentPath;
      return { create: false, value: next };
    });
  }

  async tryClaimRun(id: string, token: string, now: number, until: number) {
    await this.guard();
    const result = await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || !active(run) || run.workerUntil > now) return "skip";
      return { create: false, value: { ...run, workerToken: token, workerUntil: until } };
    });
    return result === "ok";
  }

  async releaseRun(id: string, token: string) {
    await this.guard();
    await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || run.workerToken !== token) return "skip";
      return { create: false, value: { ...run, workerToken: null, workerUntil: 0 } };
    });
  }

  private async readItem(key: string) {
    return (await readJson<TransferItem>(this.bucket, key))?.value ?? null;
  }

  async getItem(id: string) {
    const suffix = `/${safeObjectId(id)}.json`;
    const live = await listAll(this.bucket, ".folder/sync/items/");
    const found = live.find(object => object.key?.endsWith(suffix));
    if (found?.key) return this.readItem(found.key);
    const archived = (await this.keysContaining("/sync/items/")).find(key => key.endsWith(suffix));
    return archived ? this.readItem(archived) : null;
  }

  async listItems(runId: string, status?: TransferItem["status"]) {
    const keys = new Set<string>();
    for (const object of await listAll(this.bucket, itemsPrefix(runId))) {
      if (object.key?.endsWith(".json")) keys.add(object.key);
    }
    for (const key of await this.keysContaining(`/sync/items/${safeObjectId(runId)}/`)) keys.add(key);
    const items: TransferItem[] = [];
    for (const key of keys) {
      const item = await this.readItem(key);
      if (item && (!status || item.status === status)) items.push(item);
    }
    return items.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
  }

  async upsertItems(items: TransferItem[]) {
    await this.guard();
    for (const item of items) {
      await mutateJson<TransferItem>(this.bucket, itemKey(item.runId, item.id), current => {
        if (!current) return { create: true, value: item };
        if (current.value.status === "done") return "skip";
        return {
          create: false,
          value: { ...current.value, targetPath: item.targetPath, updatedAt: item.updatedAt },
        };
      });
    }
  }

  async updateItem(item: TransferItem) {
    await this.guard();
    await mutateJson<TransferItem>(this.bucket, itemKey(item.runId, item.id), current => {
      if (!current) return "skip";
      return {
        create: false,
        value: {
          ...current.value,
          status: item.status,
          targetPath: item.targetPath,
          targetVersion: item.targetVersion ?? null,
          attempts: item.attempts,
          nextAttemptAt: item.nextAttemptAt ?? null,
          error: item.error ?? null,
          updatedAt: item.updatedAt,
        },
      };
    });
  }

  async getSnapshot(jobId: string, sourcePath: string) {
    return (await readJson<SyncSnapshot>(this.bucket, snapshotKey(jobId, sourcePath)))?.value ?? null;
  }

  async listSnapshots(jobId: string) {
    const objects = await listAll(this.bucket, snapshotsPrefix(jobId));
    const snapshots: SyncSnapshot[] = [];
    for (const object of objects) {
      if (!object.key?.endsWith(".json")) continue;
      const snapshot = await readJson<SyncSnapshot>(this.bucket, object.key);
      if (snapshot) snapshots.push(snapshot.value);
    }
    return snapshots.sort((a, b) => b.syncedAt - a.syncedAt);
  }

  async deleteSnapshot(jobId: string, sourcePath: string) {
    await this.guard();
    await this.bucket.delete(snapshotKey(jobId, sourcePath));
  }

  async saveSnapshot(snapshot: SyncSnapshot) {
    await this.guard();
    await mutateJson<SyncSnapshot>(this.bucket, snapshotKey(snapshot.jobId, snapshot.sourcePath), current => ({
      create: !current,
      value: snapshot,
    }));
  }
}
