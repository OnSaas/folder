import { ulid } from "ulidx";
import {
  SCHEMA_VERSION,
  type SyncJob,
  type SyncRun,
  type TransferItem,
} from "../storage/types";
import type { ObjectMeta, StorageDriver } from "../storage/drivers/types";
import { trashObjectKey } from "../storage/drivers/types";
import { getDriver, getStoredDriver } from "../storage/drivers";
import { fileRepository } from "../repositories/file";
import { ensureOwnerAndBucket } from "../utils/owner";
import { sanitizeObjectPath } from "../utils/object-path";
import { toObjectPath } from "../utils/namespace";
import { isExcluded, isIncluded, nextRunAt, shouldCopy } from "../utils/sync-match";
import { listPendingFileEvents, markFileEventFailed, markFileEventProcessed } from "../utils/file-events";
import { getJson, setJson, delKey } from "../storage/kv";
import { keys } from "../storage/keys";
import { syncJobRepository } from "../repositories/sync";
import { stopAtCheckpoint } from "./checkpoint";
import type { SyncStore } from "./store";
import { getSyncQueue, sendSyncMessage } from "./queue";
import { getSyncStore, requireSyncStore } from "./runtime";

export const SYNC_LEASE_MS = 120_000;
export const SYNC_SCAN_PAGE = 200;
export const SYNC_BATCH_SIZE = 20;
export const SYNC_TICK_MIN_SECONDS = 300;
export const SYNC_TICK_MAX_SECONDS = 6 * 60 * 60;
export const SYNC_EVENT_DEBOUNCE_MS = 10_000;
const INLINE_BUDGET_MS = 15_000;
const MAX_RUN_ERRORS = 50;
const MAX_RETRIES = 10;

type EngineOptions = {
  store?: SyncStore;
  inline?: boolean;
  now?: number;
  deadline?: number;
  retry?: boolean;
};

function httpError(status: number, message: string) {
  const create = (globalThis as { createError?: (o: { status: number; message: string }) => Error })
    .createError;
  if (create) return create({ status, message });
  const err = new Error(message) as Error & { statusCode?: number; status?: number };
  err.statusCode = status;
  err.status = status;
  return err;
}

export function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

export function isAuthError(message: string) {
  return /(^|\D)(401|403)(\D|$)|unauthori[sz]ed|invalid[_\s-]?grant|invalid[_\s-]?token|credential|expired|forbidden|authentication/i.test(
    message
  );
}

export function isRetryableError(message: string) {
  if (isAuthError(message)) return false;
  return /(^|\D)(408|409|425|429|5\d\d)(\D|$)|rate.?limit|too many requests|timeout|timed out|network|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|temporar|unavailable|socket/i.test(
    message
  );
}

export function backoffMs(attempts: number) {
  return Math.min(SYNC_TICK_MAX_SECONDS * 1000, 15_000 * 2 ** Math.max(0, attempts));
}

function emptyStats(): SyncRun["stats"] {
  return { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 };
}

export function sourceVersionOf(meta: {
  size: number;
  updatedAt: number;
  etag?: string;
}) {
  return `${meta.size}:${Math.round(meta.updatedAt)}:${meta.etag || ""}`;
}

function joinPrefix(prefix: string, rel: string) {
  const a = sanitizeObjectPath(prefix);
  const b = sanitizeObjectPath(rel);
  return [a, b].filter(Boolean).join("/");
}

export function relativePath(path: string, prefix: string) {
  const full = sanitizeObjectPath(path);
  const base = sanitizeObjectPath(prefix);
  if (!base) return full;
  if (full === base) return "";
  if (!full.startsWith(`${base}/`)) return null;
  return full.slice(base.length + 1);
}

function overlaps(a: string, b: string) {
  const x = sanitizeObjectPath(a);
  const y = sanitizeObjectPath(b);
  if (!x || !y) return true;
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

function withoutBucket(path: string, bucketName: string) {
  const clean = sanitizeObjectPath(path);
  if (clean === bucketName) return "";
  if (clean.startsWith(`${bucketName}/`)) return clean.slice(bucketName.length + 1);
  return clean;
}

// Deterministic idempotency key: the same job+source+version always maps to the
// same transfer item, so redelivered batches and resumed runs are no-ops.
export async function transferItemId(jobId: string, sourcePath: string, version: string) {
  const data = new TextEncoder().encode(`${jobId}\n${sourcePath}\n${version}`);
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `ti_${hex.slice(0, 40)}`;
}

function runIsActive(run: SyncRun) {
  return run.status === "running" || run.status === "queued";
}

export function validateJob(job: SyncJob) {
  const sourceStorageId = job.sourceStorageId || "primary";
  if (!job.targetStorageId) throw httpError(400, "Target storage is required");
  if (sourceStorageId === job.targetStorageId) {
    throw httpError(400, "Source and target storage must differ");
  }
  if (job.targetStorageId === "primary" && job.mode !== "transfer") {
    throw httpError(400, "Target cannot be primary unless mode is transfer");
  }
  if (job.deletePolicy === "mirror" && !job.mirrorDeletes) {
    throw httpError(400, "Mirror deletion requires mirrorDeletes=true");
  }
}

export function assertNoJobConflicts(job: SyncJob, others: SyncJob[]) {
  const sourceStorageId = job.sourceStorageId || "primary";
  if (sourceStorageId === job.targetStorageId && overlaps(job.sourcePrefix, job.targetPrefix)) {
    throw httpError(409, "Source and target directories overlap");
  }
  for (const other of others) {
    if (other.id === job.id) continue;
    if (
      other.targetStorageId === job.targetStorageId &&
      overlaps(job.targetPrefix, other.targetPrefix)
    ) {
      throw httpError(409, `Target directory overlaps job ${other.id}`);
    }
    const otherSource = other.sourceStorageId || "primary";
    if (
      otherSource === job.targetStorageId &&
      other.targetStorageId === sourceStorageId &&
      overlaps(job.sourcePrefix, other.targetPrefix) &&
      overlaps(job.targetPrefix, other.sourcePrefix)
    ) {
      throw httpError(409, `Job would write back to the source of job ${other.id}`);
    }
  }
}

async function resolveDriver(storageId: string, writable = false) {
  if (!storageId || storageId === "primary") return getDriver("primary");
  return getStoredDriver(storageId, { writable, requireEnabled: true });
}

function toLogicalMeta(meta: ObjectMeta, bucketName: string): ObjectMeta {
  return { ...meta, path: withoutBucket(meta.path, bucketName) };
}

export async function listSourcePage(
  job: SyncJob,
  cursor: string | undefined
): Promise<{ items: ObjectMeta[]; nextCursor?: string }> {
  const sourceStorageId = job.sourceStorageId || "primary";
  if (sourceStorageId === "primary") {
    const { user, bucket } = await ensureOwnerAndBucket();
    const files = await fileRepository.listByUser(user.id);
    const prefix = job.sourcePrefix ? sanitizeObjectPath(job.sourcePrefix) : "";
    const logical = files
      .filter((file) => !file.deletedAt && file.type !== "folder")
      .map((file) => ({
        path: withoutBucket(file.path, bucket.name),
        size: file.size,
        contentType: file.contentType,
        updatedAt: file.updatedAt,
      }))
      .filter((item) => !prefix || item.path === prefix || item.path.startsWith(`${prefix}/`))
      .sort((a, b) => a.path.localeCompare(b.path));
    const offset = cursor ? Math.max(0, Number(cursor) || 0) : 0;
    const slice = logical.slice(offset, offset + SYNC_SCAN_PAGE);
    const nextCursor = offset + slice.length < logical.length ? String(offset + slice.length) : undefined;
    return { items: slice, nextCursor };
  }
  const driver = await resolveDriver(sourceStorageId);
  if (!cursor && job.sourcePrefix && driver.type !== "webdav") {
    const exact = await driver.head(job.sourcePrefix);
    if (exact && !exact.isDir) return { items: [exact] };
  }
  if (!driver.list) throw httpError(400, "Source storage does not support listing");
  const page = await driver.list(job.sourcePrefix, { cursor, limit: SYNC_SCAN_PAGE });
  return { items: page.items.filter((item) => !item.isDir), nextCursor: page.cursor };
}

async function listAll(driver: StorageDriver, prefix: string) {
  if (!driver.list) return [];
  const items: ObjectMeta[] = [];
  let cursor: string | undefined;
  do {
    const page = await driver.list(prefix, { cursor, limit: 500 });
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor && items.length < 10_000);
  return items;
}

export async function importLegacyJobs(store: SyncStore) {
  if (await getJson<boolean>(keys.syncD1Imported())) return { imported: 0 };
  const current = await store.listJobs();
  if (current.length > 0) {
    await setJson(keys.syncD1Imported(), true);
    return { imported: 0 };
  }
  const legacy = await syncJobRepository.list();
  for (const job of legacy) {
    const next: SyncJob = {
      ...job,
      schemaVersion: SCHEMA_VERSION,
      sourceStorageId: job.sourceStorageId || "primary",
      includes: job.includes || ["*"],
      retries: job.retries ?? 3,
      mirrorDeletes:
        job.mirrorDeletes ?? (job.deletePolicy === "mirror" || job.deletePolicy === "trash"),
      deleteThreshold: job.deleteThreshold ?? 100,
      deleteSource: job.deleteSource ?? false,
      eventTrigger: job.eventTrigger ?? false,
    };
    await store.saveJob(next);
  }
  await setJson(keys.syncD1Imported(), true);
  return { imported: legacy.length };
}

async function extendLease(store: SyncStore, run: SyncRun, now: number) {
  const until = now + SYNC_LEASE_MS;
  if (!await store.renewRunLease(run.id, run.jobId, until)) {
    run.status = "failed";
    run.phase = "done";
    run.finishedAt = now;
    run.leaseUntil = 0;
    run.errors.push({ path: "", message: "This run was superseded by a newer run" });
    await store.setCurrentPath(run.id, null);
    await store.saveRun(run);
    return false;
  }
  run.leaseUntil = Math.max(run.leaseUntil || 0, until);
  await store.saveRun(run);
  return true;
}

async function lockJob(store: SyncStore, jobId: string, now: number) {
  return store.tryLockJob(jobId, now + SYNC_LEASE_MS, now);
}

export async function startSyncRun(
  jobId: string,
  trigger: SyncRun["trigger"],
  opts: EngineOptions = {}
) {
  const now = opts.now ?? Date.now();
  const store = opts.store ?? requireSyncStore();
  await importLegacyJobs(store);
  let job = await store.getJob(jobId);
  if (!job) throw httpError(404, "Job not found");
  if (!job.enabled) return { skipped: true as const, reason: "disabled" };
  if (job.deletedAt) return { skipped: true as const, reason: "deleted" };
  if (job.pausedReason && !opts.retry) return { skipped: true as const, reason: "paused" };
  validateJob(job);
  assertNoJobConflicts(job, await store.listJobs());

  const locked = await lockJob(store, job.id, now);
  if (!locked) return { skipped: true as const, reason: "locked" };
  const currentJob = await store.getJob(job.id);
  if (!currentJob || !currentJob.enabled || (currentJob.pausedReason && !opts.retry)) {
    await store.unlockJob(job.id, now);
    return { skipped: true as const, reason: "unavailable" };
  }
  job = currentJob;

  const mode =
    job.mode === "full" ||
    (job.weeklyFullVerify &&
      (!job.lastSuccessStartedAt || now - job.lastSuccessStartedAt > 7 * 24 * 60 * 60 * 1000))
      ? "full"
      : job.mode;

  const run: SyncRun = {
    schemaVersion: SCHEMA_VERSION,
    id: ulid() as string,
    jobId: job.id,
    trigger,
    mode,
    status: "running",
    phase: "scan",
    startedAt: Math.max(now, (job.lastRunAt ?? now - 1) + 1),
    leaseUntil: now + SYNC_LEASE_MS,
    stats: emptyStats(),
    errors: [],
  };
  await store.saveRun(run);
  await store.saveJob({
    ...job,
    pausedReason: null,
    lastRunAt: run.startedAt,
    nextRunAt: job.schedule.kind === "manual" ? undefined : nextRunAt(job.schedule, now),
    updatedAt: now,
  });

  const inline = opts.inline ?? !getSyncQueue();
  try {
    if (inline) {
      await runInline(store, run, opts.deadline ?? now + INLINE_BUDGET_MS);
    } else {
      await sendSyncMessage({ type: "scan", runId: run.id });
    }
  } catch (err) {
    await failRun(store, run, err, now);
    throw err;
  }
  const latestRun = (await store.getRun(run.id)) || run;
  const latestJob = (await store.getJob(job.id)) || job;
  return { skipped: false as const, run: latestRun, job: latestJob };
}

async function runInline(store: SyncStore, run: SyncRun, deadline: number) {
  let current = run;
  while (runIsActive(current) && Date.now() < deadline) {
    if (current.phase === "scan") {
      await scanRunStep(store, current.id);
      current = (await store.getRun(current.id)) || current;
      continue;
    }
    if (current.phase === "transfer") {
      const items = await store.listItems(current.id, "pending");
      if (items.length === 0) {
        current = await finalizeRun(store, current.id);
        break;
      }
      const now = Date.now();
      const processable = items.filter((item) => !item.nextAttemptAt || item.nextAttemptAt <= now);
      if (processable.length === 0) break;
      const ids = processable.map((item) => item.id).slice(0, SYNC_BATCH_SIZE);
      await processItemBatch(store, current.id, ids);
      current = (await store.getRun(current.id)) || current;
      continue;
    }
    break;
  }
}

async function failRun(store: SyncStore, run: SyncRun, err: unknown, now: number) {
  run.status = "failed";
  run.phase = "done";
  run.finishedAt = Date.now();
  if (run.errors.length < MAX_RUN_ERRORS) {
    run.errors.push({ path: "", message: errorMessage(err) });
  }
  await store.saveRun(run);
  await store.unlockJob(run.jobId, now);
}

export async function scanRunStep(
  store: SyncStore,
  runId: string,
  now = Date.now()
): Promise<boolean> {
  const run = await store.getRun(runId);
  if (!run || !runIsActive(run) || run.phase !== "scan") return false;
  const job = await store.getJob(run.jobId);
  if (!job) {
    await failRun(store, run, httpError(404, "Job not found"), now);
    return false;
  }
  if (!await extendLease(store, run, now) || await stopAtCheckpoint(store, run, job)) return false;
  let page;
  let targetDriver;
  try {
    page = await listSourcePage(job, run.cursor);
    targetDriver = await resolveDriver(job.targetStorageId, true);
  } catch (err) {
    const message = errorMessage(err);
    if (isAuthError(message)) {
      await pauseForAuth(store, job, run, message, now);
      return false;
    }
    await failRun(store, run, err, now);
    return false;
  }
  const items: TransferItem[] = [];

  for (const meta of page.items) {
    const rel = relativePath(meta.path, job.sourcePrefix);
    if (rel === null) {
      run.stats.skipped += 1;
      continue;
    }
    const targetPath = joinPrefix(job.targetPrefix, rel || meta.path.split("/").pop() || "");
    const version = sourceVersionOf(meta);
    const route = JSON.stringify([job.sourceStorageId || "primary", meta.path, job.targetStorageId, targetPath]);
    const itemId = await transferItemId(job.id, route, version);
    if (!isIncluded(meta.path, meta.path.split("/").pop() || "", job.includes)) {
      run.stats.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    if (isExcluded(meta.path, meta.path.split("/").pop() || "", job.excludes)) {
      run.stats.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    const existing = await store.getItem(itemId);
    if (existing && existing.status === "done") {
      run.stats.skipped += 1;
      continue;
    }
    const snapshot = await store.getSnapshot(job.id, meta.path);
    let destMeta: ObjectMeta | null = null;
    try {
      destMeta = await targetDriver.head(targetPath);
    } catch (err) {
      const message = errorMessage(err);
      if (isAuthError(message)) {
        await store.upsertItems(items);
        await pauseForAuth(store, job, run, message, now);
        return false;
      }
      await failRun(store, run, err, now);
      return false;
    }

    if (run.mode === "incremental" && existing?.status === "skipped" && snapshot?.targetPath === targetPath && snapshot.version === version && destMeta) {
      run.stats.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    if (!shouldCopy(job.conflict, meta, destMeta)) {
      run.stats.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    items.push(baseItem(itemId, run, job, meta, targetPath, version, "pending", now));
  }

  run.stats.scanned += page.items.length;
  run.cursor = page.nextCursor;
  await store.upsertItems(items);
  if (await stopAtCheckpoint(store, run, job)) return false;

  if (page.nextCursor) {
    await store.saveRun(run);
    if (getSyncQueue()) await sendSyncMessage({ type: "scan", runId: run.id });
    return true;
  }

  run.phase = "transfer";
  run.cursor = undefined;
  await store.saveRun(run);

  if (getSyncQueue()) {
    const allItems = await store.listItems(run.id, "pending");
    if (allItems.length) {
      const ids = allItems.slice(0, SYNC_BATCH_SIZE).map(item => item.id);
      await sendSyncMessage({ type: "batch", runId: run.id, itemIds: ids });
    }
    if (allItems.length === 0) await finalizeRun(store, run.id);
  }
  return false;
}

function baseItem(
  id: string,
  run: SyncRun,
  job: SyncJob,
  meta: ObjectMeta,
  targetPath: string,
  version: string,
  status: TransferItem["status"],
  now: number
): TransferItem {
  return {
    id,
    runId: run.id,
    jobId: job.id,
    sourcePath: meta.path,
    targetPath,
    op: "put",
    status,
    size: meta.size,
    sourceVersion: version,
    targetVersion: null,
    attempts: 0,
    nextAttemptAt: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
}

async function pauseForAuth(
  store: SyncStore,
  job: SyncJob,
  run: SyncRun,
  message: string,
  now: number
) {
  const reason = `Authentication failed: ${message.slice(0, 300)}`;
  run.status = "paused";
  run.phase = "done";
  run.finishedAt = now;
  run.errors.push({ path: "", message: reason });
  await store.saveRun(run);
  await store.saveJob({ ...job, pausedReason: reason, updatedAt: now });
  await store.unlockJob(job.id, now);
}

async function verifyTarget(
  src: StorageDriver,
  dst: StorageDriver,
  sourcePath: string,
  targetPath: string,
  sourceMeta: ObjectMeta,
  sourceChecksum: string | null
) {
  const target = await dst.head(targetPath);
  if (!target) throw new Error("Target object missing after write");
  if (target.size !== sourceMeta.size) {
    throw new Error(`Target size mismatch: ${target.size} != ${sourceMeta.size}`);
  }
  if (sourceChecksum && src.type === dst.type && src.caps.checksum && dst.caps.checksum) {
    const targetChecksum = dst.checksum ? await dst.checksum(targetPath) : null;
    if (targetChecksum && targetChecksum !== sourceChecksum) {
      throw new Error("Target checksum mismatch");
    }
  }
}

async function driverPathFor(storageId: string, logicalPath: string, bucketName: string) {
  return (storageId || "primary") === "primary"
    ? toObjectPath(bucketName, logicalPath)
    : logicalPath;
}

async function processItem(
  store: SyncStore,
  item: TransferItem,
  job: SyncJob,
  src: StorageDriver,
  dst: StorageDriver,
  now: number,
  bucketName: string
) {
  const sourceDriverPath = await driverPathFor(job.sourceStorageId || "primary", item.sourcePath, bucketName);
  const targetDriverPath = await driverPathFor(job.targetStorageId, item.targetPath, bucketName);
  if (item.op === "delete") {
    if (dst.move && job.deletePolicy === "trash") {
      await dst.move(targetDriverPath, trashObjectKey(targetDriverPath, now));
    } else {
      await dst.delete(targetDriverPath);
    }
    item.status = "done";
    item.updatedAt = now;
    await store.updateItem(item);
    return { deleted: true, bytes: 0 };
  }

  const got = await src.get(sourceDriverPath);
  if (!got) throw new Error("Source object missing");
  const sourceMeta = got.meta;
  const sourceChecksum =
    src.checksum && src.caps.checksum ? await src.checksum(sourceDriverPath) : null;
  await dst.put(targetDriverPath, got.body, {
    contentType: got.meta.contentType,
    size: got.meta.size,
  });
  await verifyTarget(src, dst, sourceDriverPath, targetDriverPath, sourceMeta, sourceChecksum);

  if (job.mode === "transfer" && job.deleteSource) {
    await src.delete(sourceDriverPath);
  }

  item.status = "done";
  item.targetVersion = sourceVersionOf(sourceMeta);
  item.updatedAt = now;
  item.error = null;
  await store.updateItem(item);
  await store.saveSnapshot({
    jobId: job.id,
    sourcePath: item.sourcePath,
    targetPath: item.targetPath,
    version: item.sourceVersion,
    size: item.size,
    syncedAt: now,
  });
  return { deleted: false, bytes: item.size };
}

export async function processItemBatch(
  store: SyncStore,
  runId: string,
  itemIds: string[],
  now = Date.now()
) {
  const run = await store.getRun(runId);
  if (!run || !runIsActive(run)) return run;
  const job = await store.getJob(run.jobId);
  if (!job) return run;
  if (!await extendLease(store, run, now) || job.pausedReason || await stopAtCheckpoint(store, run, job)) return run;

  let src: StorageDriver;
  let dst: StorageDriver;
  try {
    src = await resolveDriver(job.sourceStorageId || "primary", job.mode === "transfer" && job.deleteSource);
    dst = await resolveDriver(job.targetStorageId, true);
  } catch (err) {
    await failRun(store, run, err, now);
    return (await store.getRun(run.id)) || run;
  }

  let bucketName = "";
  if ((job.sourceStorageId || "primary") === "primary" || job.targetStorageId === "primary") {
    bucketName = (await ensureOwnerAndBucket()).bucket.name;
  }
  for (const id of itemIds) {
    if (await stopAtCheckpoint(store, run, job)) return run;
    const item = await store.getItem(id);
    if (!item || item.runId !== run.id || item.status !== "pending") continue;
    if (item.nextAttemptAt && item.nextAttemptAt > now) {
      continue;
    }
    await store.setCurrentPath(run.id, item.sourcePath);
    try {
      const result = await processItem(store, item, job, src, dst, now, bucketName);
      if (result.deleted) run.stats.deleted += 1;
      else {
        run.stats.copied += 1;
        run.stats.bytes += result.bytes;
      }
    } catch (err) {
      const message = errorMessage(err);
      item.attempts += 1;
      item.error = message.slice(0, 500);
      item.updatedAt = now;
      if (isAuthError(message)) {
        await store.updateItem(item);
        await pauseForAuth(store, job, run, message, now);
        return (await store.getRun(run.id)) || run;
      }
      const retries = Math.min(MAX_RETRIES, job.retries ?? 3);
      if (isRetryableError(message) && item.attempts <= retries) {
        item.status = "pending";
        item.nextAttemptAt = now + backoffMs(item.attempts - 1);
        await store.updateItem(item);
      } else {
        item.status = "failed";
        item.nextAttemptAt = null;
        await store.updateItem(item);
        run.stats.failed += 1;
        if (run.errors.length < MAX_RUN_ERRORS) {
          run.errors.push({ path: item.sourcePath, message });
        }
      }
    } finally {
      await store.setCurrentPath(run.id, null);
    }
    await store.saveRun(run);
  }

  if (await stopAtCheckpoint(store, run, job)) return run;

  const remaining = await store.listItems(runId, "pending");
  if (remaining.length === 0) return finalizeRun(store, runId);
  if (!getSyncQueue()) return run;

  const ready = remaining.filter(item => !item.nextAttemptAt || item.nextAttemptAt <= now);
  const items = (ready.length ? ready : remaining)
    .slice(0, SYNC_BATCH_SIZE).map(item => item.id);
  const nextAt = Math.min(...remaining.map(item => item.nextAttemptAt ?? now));
  const delaySeconds = Math.max(1, Math.ceil((nextAt - Date.now()) / 1000));
  if (!ready.length) await extendLease(store, run, nextAt);
  await sendSyncMessage({ type: "batch", runId, itemIds: items }, ready.length ? undefined : { delaySeconds });
  return run;
}

export async function previewMirrorDeletes(jobId: string, store?: SyncStore, runId?: string) {
  const s = store ?? requireSyncStore();
  const job = await s.getJob(jobId);
  if (!job) throw httpError(404, "Job not found");
  const dst = await resolveDriver(job.targetStorageId, true);
  const isPrimaryTarget = job.targetStorageId === "primary";
  const bucketName = isPrimaryTarget ? (await ensureOwnerAndBucket()).bucket.name : "";
  const remotePrefix = isPrimaryTarget
    ? toObjectPath(bucketName, job.targetPrefix)
    : job.targetPrefix;
  const remote = await listAll(dst, remotePrefix);
  const snapshots = await s.listSnapshots(job.id);
  let wanted = new Set(snapshots.map((snapshot) => snapshot.targetPath));
  if (runId) {
    for (const item of await s.listItems(runId)) wanted.add(item.targetPath);
  } else {
    const runs = await s.listRuns(job.id, 1);
    if (runs[0]) {
      for (const item of await s.listItems(runs[0].id)) wanted.add(item.targetPath);
    }
  }
  const wantedDriver = new Set(
    [...wanted].map((path) => (isPrimaryTarget ? toObjectPath(bucketName, path) : path))
  );
  const candidates = remote
    .filter((item) => !item.isDir)
    .filter((item) => !wantedDriver.has(item.path))
    .map((item) => (isPrimaryTarget ? withoutBucket(item.path, bucketName) : item.path))
    .sort();
  const threshold = job.deleteThreshold ?? 100;
  return {
    candidates,
    count: candidates.length,
    threshold,
    allowed: job.mirrorDeletes === true && (threshold <= 0 || candidates.length <= threshold),
  };
}

async function performMirrorDeletes(store: SyncStore, run: SyncRun, job: SyncJob, now: number) {
  const preview = await previewMirrorDeletes(job.id, store, run.id);
  if (preview.count === 0) return;
  if (!preview.allowed) {
    run.errors.push({
      path: "",
      message: `Delete threshold exceeded (${preview.count} > ${preview.threshold}); run preview first`,
    });
    return;
  }
  const dst = await resolveDriver(job.targetStorageId, true);
  const bucketName =
    job.targetStorageId === "primary" ? (await ensureOwnerAndBucket()).bucket.name : "";
  for (const logicalPath of preview.candidates) {
    if (await stopAtCheckpoint(store, run, job)) return;
    const path =
      job.targetStorageId === "primary" ? toObjectPath(bucketName, logicalPath) : logicalPath;
    try {
      if (job.deletePolicy === "trash" && dst.move) {
        await dst.move(path, trashObjectKey(path, now));
      } else {
        await dst.delete(path);
      }
      run.stats.deleted += 1;
    } catch (err) {
      run.stats.failed += 1;
      if (run.errors.length < MAX_RUN_ERRORS) {
        run.errors.push({ path, message: errorMessage(err) });
      }
    }
  }
}

export async function finalizeRun(
  store: SyncStore,
  runId: string,
  now = Date.now()
): Promise<SyncRun> {
  const run = await store.getRun(runId);
  if (!run) throw httpError(404, "Run not found");
  if (!runIsActive(run)) return run;
  const job = await store.getJob(run.jobId);
  if (!job) return run;

  if (await stopAtCheckpoint(store, run, job)) return run;
  const pending = await store.listItems(run.id, "pending");
  if (pending.length > 0) {
    const next = Math.min(
      ...pending.map((item) => item.nextAttemptAt ?? now + SYNC_TICK_MIN_SECONDS * 1000)
    );
    if (getSyncQueue()) {
      await sendSyncMessage(
        {
          type: "batch",
          runId: run.id,
          itemIds: pending.map((item) => item.id),
        },
        { delaySeconds: Math.max(1, Math.ceil((next - now) / 1000)) }
      );
    }
    return run;
  }

  if (job.mirrorDeletes && (job.deletePolicy === "mirror" || job.deletePolicy === "trash")) {
    run.phase = "cleanup";
    await store.saveRun(run);
    await performMirrorDeletes(store, run, job, now);
    if (!runIsActive(run) || await stopAtCheckpoint(store, run, job)) return run;
  }

  run.status = run.stats.failed
    ? run.stats.copied || run.stats.deleted
      ? "partial"
      : "failed"
    : "success";
  run.phase = "done";
  run.finishedAt = now;
  run.leaseUntil = 0;
  await store.saveRun(run);

  const failedPaths = (await store.listItems(run.id, "failed"))
    .map((item) => item.sourcePath)
    .slice(0, 500);
  const updated: SyncJob = {
    ...job,
    lastRunAt: run.startedAt,
    lastSuccessStartedAt:
      run.status === "success" ? now : job.lastSuccessStartedAt ?? undefined,
    failedPaths,
    nextRunAt: job.schedule.kind === "manual" ? undefined : nextRunAt(job.schedule, now),
    updatedAt: now,
  };
  await store.saveJob(updated);
  await store.unlockJob(job.id, now);
  return (await store.getRun(run.id)) || run;
}

// ---- event ingestion -----------------------------------------------------

function eventPathFor(event: { bucketName: string; path: string }) {
  return withoutBucket(event.path, event.bucketName);
}

function jobMatchesEvent(job: SyncJob, event: { bucketName: string; path: string }) {
  if ((job.sourceStorageId || "primary") !== "primary") return false;
  if (!job.enabled || !job.eventTrigger || job.pausedReason) return false;
  const path = eventPathFor(event);
  const prefix = sanitizeObjectPath(job.sourcePrefix);
  return !prefix || path === prefix || path.startsWith(`${prefix}/`);
}

export async function consumeFileEvents(
  store: SyncStore,
  now = Date.now()
): Promise<{ started: string[]; postponed: number; merged: number }> {
  const events = await listPendingFileEvents(200);
  if (events.length === 0) return { started: [], postponed: 0, merged: 0 };
  const jobs = (await store.listJobs()).filter((job) => job.enabled && job.eventTrigger);
  const latest = new Map<string, (typeof events)[number]>();
  let merged = 0;
  for (const event of events) {
    const key = `${event.bucketName}\u0000${event.path}`;
    const prev = latest.get(key);
    if (prev) {
      merged += 1;
      await markFileEventProcessed(prev.id);
    }
    latest.set(key, event);
  }

  const started: string[] = [];
  let postponed = 0;
  for (const event of latest.values()) {
    if (now - event.createdAt < SYNC_EVENT_DEBOUNCE_MS) {
      postponed += 1;
      continue;
    }
    const matching = jobs.filter((job) => jobMatchesEvent(job, event));
    if (matching.length === 0) {
      await markFileEventProcessed(event.id);
      continue;
    }
    let fired = false;
    try {
      for (const job of matching) {
        const result = await startSyncRun(job.id, "event", { store, now });
        if (!result.skipped) {
          started.push(result.run.id);
          fired = true;
        }
      }
      if (fired) await markFileEventProcessed(event.id);
    } catch (err) {
      await markFileEventFailed(event.id, errorMessage(err));
    }
  }
  return { started, postponed, merged };
}

// ---- scheduler tick ------------------------------------------------------

type SchedulerState = { failures: number; nextAt: number };

const SCHED_KEY = keys.syncScheduler();

export async function getSchedulerState(): Promise<SchedulerState> {
  return (await getJson<SchedulerState>(SCHED_KEY)) || { failures: 0, nextAt: 0 };
}

export async function resetSchedulerState() {
  await delKey(SCHED_KEY);
}

async function scheduleNextTick(store: SyncStore, now: number) {
  const count = await store.countEnabledJobs();
  if (count === 0) {
    await delKey(SCHED_KEY);
    return { scheduled: false, reason: "no-enabled-jobs" };
  }
  const state = await getSchedulerState();
  if (state.nextAt > now) return { scheduled: false, reason: "already-scheduled" };
  const delay = Math.min(
    SYNC_TICK_MAX_SECONDS,
    SYNC_TICK_MIN_SECONDS * 2 ** Math.min(10, state.failures)
  );
  const nextAt = now + delay * 1000;
  await setJson(SCHED_KEY, { failures: state.failures, nextAt });
  const sent = await sendSyncMessage({ type: "tick", reason: "chain" }, { delaySeconds: delay });
  return { scheduled: sent, delay };
}

export async function runSchedulerTick(opts: EngineOptions = {}) {
  const now = opts.now ?? Date.now();
  const store = opts.store ?? requireSyncStore();
  try {
    await importLegacyJobs(store);
    const events = await consumeFileEvents(store, now);
    const due = await store.listDueJobs(now);
    const started: string[] = [];
    for (const job of due.slice(0, 25)) {
      try {
        const result = await startSyncRun(job.id, "schedule", { store, now, inline: opts.inline });
        if (!result.skipped) started.push(result.run.id);
      } catch {
        // One broken job must not stop the tick chain or other due jobs.
      }
    }
    await setJson(SCHED_KEY, { failures: 0, nextAt: 0 });
    await scheduleNextTick(store, now);
    return { started, events, due: due.length };
  } catch (err) {
    const state = await getSchedulerState();
    const failures = state.failures + 1;
    await setJson(SCHED_KEY, { failures, nextAt: 0 });
    const delay = Math.min(
      SYNC_TICK_MAX_SECONDS,
      SYNC_TICK_MIN_SECONDS * 2 ** Math.min(10, failures)
    );
    await sendSyncMessage({ type: "tick", reason: "retry" }, { delaySeconds: delay });
    throw err;
  }
}

/** Manual runs restart the tick chain after it may have been broken. */
export async function ensureTickChain(store?: SyncStore, now = Date.now()) {
  const s = store ?? getSyncStore();
  if (!s || !getSyncQueue()) return;
  const state = await getSchedulerState();
  if (state.nextAt > now) return;
  await scheduleNextTick(s, now);
}

export async function listJobRuns(jobId: string, store?: SyncStore) {
  const s = store ?? requireSyncStore();
  return s.listRuns(jobId);
}

export async function getJobWithImport(id: string, store?: SyncStore) {
  const s = store ?? requireSyncStore();
  await importLegacyJobs(s);
  return s.getJob(id);
}

export async function listJobsWithImport(store?: SyncStore) {
  const s = store ?? requireSyncStore();
  await importLegacyJobs(s);
  return s.listJobs();
}
