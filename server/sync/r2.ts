import type {
  SyncJob,
  SyncRun,
  SyncSnapshot,
  SyncStopRequest,
  TransferItem,
} from "../storage/types";
import {
  SyncRunVersionConflictError,
  type ClearResult,
  type DeleteRunResult,
  type SyncStatsDelta,
  type PendingSyncItem,
  type PendingBatch,
  type SyncRunSummary,
  type SyncStore,
} from "./store";
import { clearStoredRuns, deleteStoredRun } from "./r2-purge";
import {
  type FolderBucket,
  type FolderHead,
  quotedEtag,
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
  syntheticStatsId,
} from "./r2-layout";

const RUN_FILE = /^\.folder\/sync\/runs\/[^/]+\.json$/;

type ListedRun = { key: string; summary: SyncRunSummary; doc?: RunDocument };

function runMetadata(run: RunDocument): Record<string, string> {
  const { id, jobId, trigger, status, startedAt } = run;
  return { id, jobId, trigger, status, startedAt: String(startedAt) };
}

function itemMetadata(item: TransferItem): Record<string, string> {
  const { status, id, sourcePath, nextAttemptAt } = item;
  // Leave room under R2's metadata size limit for UTF-8 paths and IDs.
  if (status !== "pending" || id.length + sourcePath.length > 450) return { status };
  return { status, id, sourcePath, nextAttemptAt: nextAttemptAt == null ? "none" : String(nextAttemptAt) };
}

const statFields = ["scanned", "copied", "skipped", "deleted", "failed", "bytes"] as const;
const totalStatFields = ["totalFiles", "totalBytes"] as const;

function statsMetadata(stats: StatsEvent): Record<string, string> {
  return Object.fromEntries([
    ...statFields.map(field => [field, String(stats[field])] as const),
    ...totalStatFields.map(field => [field, String(stats[field] ?? 0)] as const),
  ]);
}

function listedSummary(object: FolderHead): SyncRunSummary | null {
  const meta = object.customMetadata;
  if (!meta?.id || !meta.jobId || !meta.trigger || !meta.status || !meta.startedAt) return null;
  const startedAt = Number(meta.startedAt);
  if (!Number.isFinite(startedAt)) return null;
  return {
    id: meta.id,
    jobId: meta.jobId,
    trigger: meta.trigger as SyncRun["trigger"],
    status: meta.status as SyncRun["status"],
    startedAt,
  };
}

function newestFirst(a: ListedRun, b: ListedRun) {
  return b.summary.startedAt - a.summary.startedAt || b.summary.id.localeCompare(a.summary.id);
}

// Old objects have no listing metadata. Reuse their bodies only when R2
// returns the same ETag, and bound the cache per binding.
const legacyRunCache = new WeakMap<FolderBucket, Map<string, { etag: string; doc: RunDocument }>>();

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
    const objects = await listAll(this.bucket, ".folder/sync/runs/", { delimiter: "/" });
    const docs: RunDocument[] = [];
    for (const object of objects) {
      if (!object.key || !RUN_FILE.test(object.key)) continue;
      const doc = await readJson<RunDocument>(this.bucket, object.key);
      if (doc) docs.push(doc.value);
    }
    return docs;
  }

  private async listedRuns(): Promise<ListedRun[]> {
    const objects = await listAll(this.bucket, ".folder/sync/runs/", { delimiter: "/", include: ["customMetadata"] });
    let cache = legacyRunCache.get(this.bucket);
    if (!cache) {
      cache = new Map();
      legacyRunCache.set(this.bucket, cache);
    }
    const runs: ListedRun[] = [];
    for (const object of objects) {
      const key = object.key;
      if (!key || !RUN_FILE.test(key)) continue;
      const summary = listedSummary(object);
      if (summary) {
        runs.push({ key, summary });
        continue;
      }
      const etag = quotedEtag(object);
      const cached = cache.get(key);
      if (etag && cached?.etag === etag) {
        runs.push({ key, summary: cached.doc, doc: cached.doc });
        continue;
      }
      const loaded = await readJson<RunDocument>(this.bucket, key);
      if (!loaded) continue;
      if (loaded.etag) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(key, { etag: loaded.etag, doc: loaded.value });
      }
      runs.push({ key, summary: loaded.value, doc: loaded.value });
    }
    return runs;
  }

  private async readListedRun(run: ListedRun) {
    return run.doc ?? (await readJson<RunDocument>(this.bucket, run.key))?.value ?? null;
  }

  private async hydrateListedRuns(runs: ListedRun[]) {
    const result = await Promise.all(runs.map(async run => {
      const doc = await this.readListedRun(run);
      return doc ? this.hydrate(doc) : null;
    }));
    return result.filter(run => run !== null);
  }

  private async hydrate(doc: RunDocument): Promise<SyncRun> {
    return runToSyncRun(doc, await this.statsFor(doc.id));
  }

  private async statsFor(runId: string) {
    const objects = await listAll(this.bucket, statsPrefix(runId), { include: ["customMetadata"] });
    const total = emptyStats();
    for (const { key, customMetadata } of objects) {
      if (!key?.endsWith(".json")) continue;
      if (customMetadata && statFields.every(field =>
        customMetadata[field] && Number.isFinite(Number(customMetadata[field]))
      )) {
        for (const field of statFields) total[field] += Number(customMetadata[field]);
        for (const field of totalStatFields) {
          if (customMetadata[field] && Number.isFinite(Number(customMetadata[field]))) {
            total[field] = (total[field] ?? 0) + Number(customMetadata[field]);
          }
        }
      } else {
        const event = await readJson<StatsEvent>(this.bucket, key);
        if (event) for (const field of [...statFields, ...totalStatFields]) {
          total[field] = (total[field] ?? 0) + (event.value[field] ?? 0);
        }
      }
    }
    return total;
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

  async tryLockJob(id: string, until: number, now: number, checkJob = true) {
    await this.guard();
    if (checkJob && !await this.getJob(id)) return false;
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

  async getRunState(id: string) {
    const run = (await readJson<RunDocument>(this.bucket, runKey(id)))?.value;
    if (!run) return null;
    const { trigger, status, phase, stopRequested } = run;
    return { id: run.id, trigger, status, phase, stopRequested };
  }

  async getRun(id: string) {
    const doc = await readJson<RunDocument>(this.bucket, runKey(id));
    return doc ? this.hydrate(doc.value) : null;
  }

  async getActiveRun(jobId: string) {
    const runs = (await this.listedRuns())
      .filter(({ summary }) => summary.jobId === jobId && active(summary))
      .sort(newestFirst);
    for (const run of runs) {
      const doc = await this.readListedRun(run);
      if (doc && doc.jobId === jobId && active(doc)) return runToSyncRun(doc, emptyStats());
    }
    return null;
  }

  private async recentRunEntries(limit: number, syncOnly: boolean) {
    return (await this.listedRuns())
      .filter(({ summary }) => !syncOnly || summary.trigger !== "immediate")
      .sort((a, b) => Number(active(b.summary)) - Number(active(a.summary)) || newestFirst(a, b))
      .slice(0, limit);
  }

  async listRecentRunSummaries(limit: number, syncOnly = false): Promise<SyncRunSummary[]> {
    return (await this.recentRunEntries(limit, syncOnly)).map(({ summary }) => {
      const { id, jobId, trigger, status, startedAt } = summary;
      return { id, jobId, trigger, status, startedAt };
    });
  }

  async listRecentRuns(limit: number, syncOnly = false) {
    return this.hydrateListedRuns(await this.recentRunEntries(limit, syncOnly));
  }

  async listRuns(jobId: string, limit = 30) {
    const runs = (await this.listedRuns()).filter(({ summary }) => summary.jobId === jobId)
      .sort(newestFirst)
      .slice(0, limit);
    return this.hydrateListedRuns(runs);
  }

  async createSyncRun(run: SyncRun, job: SyncJob) {
    await this.guard();
    const doc = this.createRun(run, 1, job);
    if (!await putJson(this.bucket, runKey(run.id), doc, "*", runMetadata(doc))) {
      throw new SyncRunVersionConflictError();
    }
    return runToSyncRun(doc, emptyStats());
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
        : this.createRun(run, expected + 1, await this.getJob(run.jobId));
      const written = await putJson(this.bucket, key, next, current ? current.etag : "*", runMetadata(next));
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

  private createRun(run: SyncRun, version: number, job: SyncJob | null): RunDocument {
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
    const event: StatsEvent = { id, ...stats, at: Date.now(), synthetic: true };
    await putJson(this.bucket, statsKey(run.id, id), event, "*", statsMetadata(event));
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
        totalFiles: delta.totalFiles ?? 0,
        totalBytes: delta.totalBytes ?? 0,
        at: Date.now(),
      };
      const written = await putJson(this.bucket, statsKey(id, eventId), event, "*", statsMetadata(event));
      if (written) return this.statsFor(id);
      await pause(attempt);
    }
    throw new SyncRunVersionConflictError();
  }

  async acceptEventRun(eventId: string, run: SyncRun, job?: SyncJob) {
    await this.guard();
    const key = deliveryKey(eventId, run.jobId);
    if (await readJson<DeliveryDocument>(this.bucket, key)) return false;
    try {
      if (job) Object.assign(run, await this.createSyncRun(run, job));
      else await this.saveRun(run);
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
    }, runMetadata);
    return result === "ok";
  }

  async requestStop(id: string, operation: SyncStopRequest) {
    await this.guard();
    const result = await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || !active(run)) return "skip";
      if (run.trigger === "immediate" && !(run.phase === "transfer" && operation === "cancel")) return "skip";
      return { create: false, value: { ...run, stopRequested: operation } };
    }, runMetadata);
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
    }, runMetadata);
  }

  async tryClaimRun(id: string, token: string, now: number, until: number) {
    await this.guard();
    const result = await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || !active(run) || run.workerUntil > now) return "skip";
      return { create: false, value: { ...run, workerToken: token, workerUntil: until } };
    }, runMetadata);
    return result === "ok";
  }

  async releaseRun(id: string, token: string) {
    await this.guard();
    await mutateJson<RunDocument>(this.bucket, runKey(id), current => {
      const run = current?.value;
      if (!run || run.workerToken !== token) return "skip";
      return { create: false, value: { ...run, workerToken: null, workerUntil: 0 } };
    }, runMetadata);
  }

  async deleteRun(id: string): Promise<DeleteRunResult> {
    await this.guard();
    return deleteStoredRun(this.bucket, id);
  }

  async deleteFinishedRuns(): Promise<ClearResult> {
    await this.guard();
    return clearStoredRuns(this.bucket);
  }

  private async readItem(key: string) {
    return (await readJson<TransferItem>(this.bucket, key))?.value ?? null;
  }

  async getItem(id: string, runId?: string) {
    if (runId !== undefined) return this.readItem(itemKey(runId, id));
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

  /** Active runs have live items. Historical reads still use listItems. */
  async listPendingItems(runId: string) {
    const items: PendingSyncItem[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: itemsPrefix(runId), cursor, limit: 1000, include: ["customMetadata"],
      });
      for (const object of page.objects) {
        const item = await this.pendingItem(object);
        if (item) items.push(item);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return items.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
  }

  private async pendingItem({ key, customMetadata }: FolderHead): Promise<PendingSyncItem | undefined> {
    if (!key?.endsWith(".json")) return;
    const status = customMetadata?.status;
    if (status === "done" || status === "skipped" || status === "failed") return;
    const nextAttemptAt = customMetadata?.nextAttemptAt === "none" ? null : Number(customMetadata?.nextAttemptAt);
    if (status === "pending" && customMetadata?.id && customMetadata.sourcePath !== undefined &&
        (nextAttemptAt === null || Number.isFinite(nextAttemptAt))) {
      return { id: customMetadata.id, sourcePath: customMetadata.sourcePath, nextAttemptAt };
    }
    const item = await this.readItem(key);
    if (item?.status === "pending") return item;
  }

  async pendingBatch(runId: string, limit: number, now: number, after?: string): Promise<PendingBatch> {
    const items: PendingSyncItem[] = [];
    let nextAt: number | undefined;
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: itemsPrefix(runId), cursor, limit: 128, include: ["customMetadata"],
        startAfter: !cursor && after !== undefined ? itemKey(runId, after) : undefined,
      });
      for (const object of page.objects) {
        const item = await this.pendingItem(object);
        if (!item) continue;
        if ((item.nextAttemptAt ?? 0) <= now) items.push(item);
        else nextAt = Math.min(nextAt ?? Infinity, item.nextAttemptAt!);
        if (items.length >= limit) return { items, nextAt };
      }
      if (page.truncated && (!page.cursor || page.cursor === cursor)) {
        throw new Error("Could not continue listing pending sync items");
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return { items, nextAt };
  }

  async upsertItems(items: TransferItem[]) {
    await this.guard();
    for (const item of items) {
      const key = itemKey(item.runId, item.id);
      if (await putJson(this.bucket, key, item, "*", itemMetadata(item))) continue;
      await mutateJson<TransferItem>(this.bucket, key, current => {
        if (!current) return { create: true, value: item };
        if (current.value.status === "done") return "skip";
        return {
          create: false,
          value: { ...current.value, targetPath: item.targetPath, updatedAt: item.updatedAt },
        };
      }, itemMetadata);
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
    }, itemMetadata);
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
