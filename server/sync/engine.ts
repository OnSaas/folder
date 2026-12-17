import { pathPage } from "../storage/drivers/path-page";
import { notifyRun } from "../notifications/notify";
import { isFolderDescendant } from "../../shared/utils/sync-scope";
import { normalizeSyncFolders } from "../utils/sync-scope";
import { checkSyncSourceFolder, listScopedSourcePage, scanDirectoryTree } from "./source-folders";
import { recoverDeadLetterReplays } from "./dead-letters";
import { recoverFileEventOutbox } from "../utils/file-event-outbox";
import { archiveOldRecords } from "./r2-archive";
import { R2SyncStore } from "./r2";
import { ulid } from "ulidx";
import {
  SCHEMA_VERSION,
  type SyncJob,
  type SyncRun,
  type TransferItem,
} from "../storage/types";
import { OPENLIST_REACHABILITY_ERROR } from "../storage/drivers/openlist";
import type { ObjectMeta, StorageDriver } from "../storage/drivers/types";
import { prepareSystemWrite, recoverVerifiedSystemWrites } from "../services/files";
import { assertCopiedContent, hashTransferBody } from "../utils/copy-verification";
import { SOURCE_RETAINED } from "../utils/transfer";
import { getDriver, getStoredDriver } from "../storage/drivers";
import { fileRepository } from "../repositories/file";
import { storageRepository } from "../repositories/storage";
import { configuredBucketName, ensureOwnerAndBucket, findOwnerBucket } from "../utils/owner";
import { sanitizeObjectPath } from "../utils/object-path";
import { isReservedSyncPrefix, isStateEntry, isStateRelPath, isTrashPath } from "../utils/state-folder";
import { toObjectPath } from "../utils/namespace";
import { INVALID_CRON_SCHEDULE, isExcluded, isIncluded, nextRunAt, shouldCopy } from "../utils/sync-match";
import { nudgeAutoclean } from "../autoclean/nudge";
import { fileEventDelivery, listPendingFileEvents, markFileEventFailed, markFileEventProcessed } from "../utils/file-events";
import { ensureSchedulerTick, SYNC_TICK_MAX_SECONDS } from "./scheduler";
export { getSchedulerState, SYNC_TICK_MIN_SECONDS } from "./scheduler";
import { stopAtCheckpoint } from "./checkpoint";
import type { SyncStatsDelta, SyncStore } from "./store";
import { getSyncQueue, sendSyncMessage } from "./queue";
import { getBlobBinding, getSyncStore, requireSyncStore } from "./runtime";

export const SYNC_LEASE_MS = 120_000;
// Workers Free allows 50 fetches per invocation. OpenList scan uses one head
// per destination item, up to two source calls, and one login per endpoint.
export const SYNC_SCAN_PAGE = 12;
// OpenList transfer uses two source fetches, one put, one head, and two
// verification fetches per item. Leave room for both logins and download redirects.
export const SYNC_BATCH_SIZE = 2;
const EXTERNAL_PREVIEW_HEAD_LIMIT = 5;
const SCAN_PATH_PREFIX = "sync-path:";
const SCAN_LEGACY_PATH_PREFIX = "sync-legacy-path:";
const SCAN_TREE_PREFIX = "sync-tree:";
const SCAN_S3_PREFIX = "sync-s3:";
export const SYNC_EVENT_DEBOUNCE_MS = 10_000;
const INLINE_BUDGET_MS = 15_000;
const MAX_RUN_ERRORS = 50;
const MAX_RETRIES = 10;

type EngineOptions = {
  eventId?: string;
  store?: SyncStore;
  inline?: boolean;
  now?: number;
  deadline?: number;
  retry?: boolean;
  queuedTick?: boolean;
  dueOnly?: boolean;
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
  // A fetch exception has no upstream auth response. Its timing and error text
  // can contain 401/403 or other words used by the legacy message classifier.
  if (message.startsWith(OPENLIST_REACHABILITY_ERROR)) return false;
  return /(^|\D)(401|403)(\D|$)|unauthori[sz]ed|invalid[_\s-]?grant|invalid[_\s-]?token|credential|expired|forbidden|authentication/i.test(
    message
  );
}

export function isRetryableError(message: string, status?: number) {
  if (isAuthError(message)) return false;
  if (status !== undefined && status >= 500 && status < 600) return true;
  return /(^|\D)(408|409|425|429|5\d\d)(\D|$)|internal server error|rate.?limit|too many requests|too many subrequests|timeout|timed out|network|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|temporar|unavailable|socket/i.test(
    message
  );
}

export function backoffMs(attempts: number) {
  return Math.min(SYNC_TICK_MAX_SECONDS * 1000, 15_000 * 2 ** Math.max(0, attempts));
}

function emptyStats(): SyncRun["stats"] {
  return { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0, totalFiles: 0, totalBytes: 0 };
}

async function addRunStats(store: SyncStore, run: SyncRun, delta: SyncStatsDelta) {
  const stats = await store.incrementRunStats(run.id, delta);
  if (stats) {
    run.stats = stats;
    return stats;
  }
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
  return run.stats;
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

/**
 * The one source-to-target mapping for a sync job, shared by scan and by
 * mirror-delete snapshot attribution.
 *
 * Syncing a named folder keeps that folder as one level under the target:
 * sourcePrefix "a/nodewarden" into targetPrefix "Folder" lands at
 * "Folder/nodewarden/...", without the parent path "a". A root source
 * (empty sourcePrefix) adds no level. With sourceFolders the relative
 * structure below sourcePrefix is already preserved, so only the case
 * where the selected folder is the source folder itself gains its name
 * back; deeper selections are never wrapped twice. A single-file source
 * (sourcePath === sourcePrefix) lands as targetPrefix + file name.
 *
 * Returns null when sourcePath is outside the job's source scope.
 */
export function targetPathForJob(
  job: Pick<SyncJob, "sourcePrefix" | "targetPrefix" | "sourceFolders">,
  sourcePath: string
): string | null {
  const rel = relativePath(sourcePath, job.sourcePrefix);
  if (rel === null) return null;
  const prefix = sanitizeObjectPath(job.sourcePrefix);
  const folders = job.sourceFolders?.length ? job.sourceFolders : null;
  if (folders && !folders.some(folder => isFolderDescendant(sanitizeObjectPath(sourcePath), folder))) {
    return null;
  }
  const keepsOuterName = Boolean(prefix) && (!folders || folders.some(folder => sanitizeObjectPath(folder) === prefix));
  const scoped = keepsOuterName ? joinPrefix(prefix.split("/").pop() || "", rel) : rel;
  return joinPrefix(job.targetPrefix, scoped || sanitizeObjectPath(sourcePath).split("/").pop() || "");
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

// A transfer item is idempotent within one run; later runs recheck the destination.
export async function transferItemId(runId: string, sourcePath: string, version: string) {
  const data = new TextEncoder().encode(`${runId}\n${sourcePath}\n${version}`);
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `ti_${hex.slice(0, 40)}`;
}

function runIsActive(run: SyncRun) {
  return run.status === "running" || run.status === "queued";
}

export function validateJob(job: SyncJob, bucketName = "") {
  const sourceStorageId = job.sourceStorageId || "primary";
  if (!job.targetStorageId) throw httpError(400, "Target storage is required");
  if (sourceStorageId === job.targetStorageId) {
    throw httpError(400, "Source and target storage must differ");
  }
  if ([job.sourcePrefix, job.targetPrefix].some(path => isReservedSyncPrefix(path, bucketName))) {
    throw httpError(400, "不能同步内部路径");
  }
  if (job.sourceFolders !== undefined) {
    const folders = normalizeSyncFolders(job.sourceFolders, sanitizeObjectPath(job.sourcePrefix));
    if (folders.some((folder, index) => folder !== job.sourceFolders?.[index])) {
      throw httpError(400, "Invalid stored folder selection");
    }
  }
  if (job.deletePolicy === "mirror" && !job.mirrorDeletes) {
    throw httpError(400, "Mirror deletion requires mirrorDeletes=true");
  }
}

export async function validateStoredJob(job: SyncJob) {
  let bucketName = "";
  if ((job.sourceStorageId || "primary") === "primary" || job.targetStorageId === "primary") {
    try {
      bucketName = (await findOwnerBucket())?.name ?? configuredBucketName();
    } catch {
      bucketName = "";
    }
  }
  validateJob(job, bucketName);
}

type StorageRoute = { identity: string; prefix: string };

export async function syncStorageRoutes() {
  const routes = new Map<string, StorageRoute>();
  for (const storage of await storageRepository.list()) {
    if (!["s3", "webdav", "r2", "openlist"].includes(storage.type) || !storage.config.endpoint) continue;
    const url = String(storage.config.endpoint);
    if (!URL.canParse(url)) continue;
    const endpoint = new URL(url);
    endpoint.hash = "";
    endpoint.search = "";
    const prefix = sanitizeObjectPath(String(storage.config.rootPrefix ?? ""));
    const instance = `${endpoint.origin}${endpoint.pathname.replace(/\/$/, "")}`;
    let identity = `s3:${instance}:${String(storage.config.bucket || "")}`;
    if (storage.type === "webdav") identity = `webdav:${endpoint.origin}`;
    if (storage.type === "openlist") identity = `openlist:${instance.replace(/\/+$/, "")}`;
    routes.set(storage.id, {
      identity,
      prefix: storage.type === "webdav" ? joinPrefix(endpoint.pathname, prefix) : prefix,
    });
  }
  return routes;
}

export function assertNoJobConflicts(job: SyncJob, others: SyncJob[], routes = new Map<string, StorageRoute>()) {
  const identity = (id: string) => routes.get(id)?.identity ?? id;
  const source = (edge: SyncJob) => identity(edge.sourceStorageId || "primary");
  const target = (edge: SyncJob) => identity(edge.targetStorageId);
  const sourcePath = (edge: SyncJob) => joinPrefix(routes.get(edge.sourceStorageId || "primary")?.prefix ?? "", edge.sourcePrefix);
  const targetPath = (edge: SyncJob) => joinPrefix(routes.get(edge.targetStorageId)?.prefix ?? "", edge.targetPrefix);
  const edges = others.filter(other => other.id !== job.id && other.enabled);
  for (const other of edges) {
    if (target(other) === target(job) && overlaps(targetPath(job), targetPath(other))) {
      throw httpError(409, `Target directory overlaps job ${other.id}`);
    }
  }

  const queue = [job];
  const visited = new Set([job.id]);
  for (const edge of queue) {
    if (target(edge) === source(job) && overlaps(targetPath(edge), sourcePath(job))) {
      throw httpError(409, "已阻止：同步任务形成环路");
    }
    for (const next of edges) {
      if (!visited.has(next.id) && target(edge) === source(next) && overlaps(targetPath(edge), sourcePath(next))) {
        queue.push(next);
        visited.add(next.id);
      }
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
  if (job.sourceFolders?.length) return listScopedSourcePage(job, cursor);
  const sourceStorageId = job.sourceStorageId || "primary";
  if (sourceStorageId === "primary") {
    const { user, bucket } = await ensureOwnerAndBucket();
    const prefix = job.sourcePrefix ? sanitizeObjectPath(job.sourcePrefix) : "";
    const logical = await fileRepository.selectByUser(user.id, file => {
      if (file.deletedAt || file.type === "folder" || isStateEntry(file.path, bucket.name)) return;
      const path = withoutBucket(file.path, bucket.name);
      if ((prefix && path !== prefix && !path.startsWith(`${prefix}/`)) || isStateEntry(path, prefix)) return;
      return { path, size: file.size, contentType: file.contentType, updatedAt: file.updatedAt };
    });
    // Existing numeric checkpoints retain their original ordering for the
    // transition. All new checkpoints record the last emitted object path.
    const legacyOffset = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
    const legacyAfter = cursor?.startsWith(SCAN_LEGACY_PATH_PREFIX) ? cursor.slice(SCAN_LEGACY_PATH_PREFIX.length) : undefined;
    if (legacyOffset || legacyAfter !== undefined) {
      const remaining = logical.sort((a, b) => a.path.localeCompare(b.path) || (a.path < b.path ? -1 : 1))
        .slice(legacyOffset).filter(item => legacyAfter === undefined || item.path.localeCompare(legacyAfter) > 0 ||
          (item.path.localeCompare(legacyAfter) === 0 && item.path > legacyAfter));
      const items = remaining.slice(0, SYNC_SCAN_PAGE);
      return { items, nextCursor: remaining.length > items.length
        ? SCAN_LEGACY_PATH_PREFIX + items.at(-1)!.path : undefined };
    }
    const page = pathPage(logical, SYNC_SCAN_PAGE, cursor?.startsWith(SCAN_PATH_PREFIX)
      ? cursor.slice(SCAN_PATH_PREFIX.length) : undefined);
    return { items: page.items, nextCursor: page.after === undefined ? undefined : SCAN_PATH_PREFIX + page.after };
  }
  const driver = await resolveDriver(sourceStorageId);
  if (!cursor && job.sourcePrefix && driver.type !== "webdav") {
    const exact = await driver.head(job.sourcePrefix);
    if (exact && !exact.isDir) return { items: [exact] };
  }
  if (!driver.list) throw httpError(400, "Source storage does not support listing");
  if (driver.listDirectory) {
    const page = await scanDirectoryTree(sourceStorageId, [job.sourcePrefix],
      cursor?.startsWith(SCAN_TREE_PREFIX) ? cursor.slice(SCAN_TREE_PREFIX.length) : undefined, true);
    return { items: page.items, nextCursor: page.nextCursor && SCAN_TREE_PREFIX + page.nextCursor };
  }
  const s3Recursive = driver.type === "s3" && Boolean(driver.listRecursive);
  const native = s3Recursive
    ? (cursor?.startsWith(SCAN_S3_PREFIX) ? cursor.slice(SCAN_S3_PREFIX.length) : undefined)
    : cursor;
  const relisted = native?.startsWith(SCAN_PATH_PREFIX)
    ? JSON.parse(native.slice(SCAN_PATH_PREFIX.length)) as { cursor?: string; after: string }
    : native?.startsWith("sync-offset:")
      ? JSON.parse(native.slice("sync-offset:".length)) as { cursor?: string; after?: string }
      : { cursor: native, after: undefined };
  const options = { cursor: relisted.cursor, limit: SYNC_SCAN_PAGE };
  const page = driver.listRecursive
    ? await driver.listRecursive(job.sourcePrefix, options)
    : await driver.list(job.sourcePrefix, options);
  const files = page.items.filter(item => !item.isDir && !isStateEntry(item.path, job.sourcePrefix));
  const { items, after } = pathPage(files, SYNC_SCAN_PAGE, relisted.after);
  if (after === undefined && page.cursor && page.cursor === relisted.cursor) {
    throw httpError(502, "Could not continue listing source storage");
  }
  const next = after === undefined ? page.cursor : SCAN_PATH_PREFIX + JSON.stringify({ cursor: relisted.cursor, after });
  return { items, nextCursor: next && (s3Recursive ? SCAN_S3_PREFIX + next : next) };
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
    await notifyRun(run, (await store.getJob(run.jobId))?.name ?? run.jobId);
    return false;
  }
  run.leaseUntil = Math.max(run.leaseUntil || 0, until);
  await store.saveRun(run);
  return true;
}

export async function startSyncRun(
  jobId: string,
  trigger: SyncRun["trigger"],
  opts: EngineOptions = {}
) {
  const now = opts.now ?? Date.now();
  const store = opts.store ?? requireSyncStore();
  const initialJob = await store.getJob(jobId);
  if (!initialJob) throw httpError(404, "Job not found");
  if (!initialJob.enabled) return { skipped: true as const, reason: "disabled" };
  if (initialJob.deletedAt) return { skipped: true as const, reason: "deleted" };
  if (initialJob.pausedReason && !opts.retry) return { skipped: true as const, reason: "paused" };

  // Check before replacing an expired lock so an active worker keeps its token.
  const activeBeforeLock = await store.getActiveRun(jobId);
  if (activeBeforeLock) return { skipped: true as const, reason: "running" as const, run: activeBeforeLock };
  const locked = await store.tryLockJob(jobId, now + SYNC_LEASE_MS, now, false);
  if (!locked) {
    const active = await store.getActiveRun(jobId);
    if (active) return { skipped: true as const, reason: "running" as const, run: active };
    return { skipped: true as const, reason: "locked" as const };
  }
  let job: SyncJob;
  let scheduledAt: number | undefined;
  try {
    const currentJob = await store.getJob(jobId);
    if (!currentJob?.enabled || currentJob.deletedAt || (currentJob.pausedReason && !opts.retry)) {
      await store.unlockJob(jobId, now);
      return { skipped: true as const, reason: "unavailable" };
    }
    if (opts.dueOnly && (currentJob.schedule.kind === "manual" || currentJob.nextRunAt == null || currentJob.nextRunAt > now)) {
      await store.unlockJob(jobId, now);
      return { skipped: true as const, reason: "not-due" };
    }
    const active = await store.getActiveRun(jobId);
    if (active) {
      await store.unlockJob(jobId, now);
      return { skipped: true as const, reason: "running" as const, run: active };
    }
    job = currentJob;
    scheduledAt = nextRunAt(job.schedule, job.schedule.kind === "cron" ? now + 1 : now);
    if (trigger === "schedule" && job.schedule.kind === "cron" && scheduledAt === undefined) {
      await store.saveJob({ ...job, pausedReason: INVALID_CRON_SCHEDULE, nextRunAt: undefined, updatedAt: now });
      await store.unlockJob(jobId, now);
      return { skipped: true as const, reason: "paused" };
    }
    await validateStoredJob(job);
    const [jobs, routes] = await Promise.all([store.listJobs(), syncStorageRoutes()]);
    assertNoJobConflicts(job, jobs, routes);
  } catch (error) {
    await store.unlockJob(jobId, now);
    throw error;
  }

  const mode =
    job.mode === "full" ||
    (job.weeklyFullVerify &&
      (!job.lastSuccessStartedAt || now - job.lastSuccessStartedAt > 7 * 24 * 60 * 60 * 1000))
      ? "full"
      : job.mode;

  let run: SyncRun = {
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
  if (opts.eventId && store instanceof R2SyncStore) {
    try {
      if (!await store.acceptEventRun(opts.eventId, run, job)) {
        await store.unlockJob(job.id, now);
        return { skipped: true as const, reason: "accepted" };
      }
    } catch (error) {
      await store.unlockJob(job.id, now);
      throw error;
    }
  } else {
    run = store instanceof R2SyncStore ? await store.createSyncRun(run, job) : await store.saveRun(run);
  }
  const savedJob = await store.saveJob({
    ...job,
    pausedReason: null,
    lastRunAt: run.startedAt,
    nextRunAt: scheduledAt,
    updatedAt: now,
  });

  const inline = opts.inline ?? !getSyncQueue();
  if (inline) {
    const token = crypto.randomUUID();
    const claimedAt = Date.now();
    if (await store.tryClaimRun(run.id, token, claimedAt, claimedAt + SYNC_LEASE_MS)) {
      const worker = store instanceof R2SyncStore ? store.withLease(run.id, token) : store;
      try {
        await runInline(worker, run, opts.deadline ?? now + INLINE_BUDGET_MS);
      } catch (error) {
        const current = await worker.getRun(run.id);
        if (current && runIsActive(current)) await failRun(worker, current, error, now);
        throw error;
      } finally {
        await store.releaseRun(run.id, token);
      }
    }
    const latestRun = (await store.getRun(run.id)) || run;
    const latestJob = (await store.getJob(job.id)) || savedJob;
    return { skipped: false as const, run: latestRun, job: latestJob };
  }
  try {
    if (!await sendSyncMessage({ type: "scan", runId: run.id })) throw new Error("Missing sync queue");
  } catch {
    console.warn("调度异常：运行已保存，等待重新投递", run.id);
  }
  return { skipped: false as const, run, job: savedJob };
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
      const pending = await nextPendingBatch(store, current, Date.now());
      if (pending.items.length === 0 && pending.nextAt !== undefined) break;
      await processItemBatch(store, current.id, pending.items.map(item => item.id));
      current = (await store.getRun(current.id)) || current;
      continue;
    }
    if (current.phase === "cleanup") await finalizeRun(store, current.id);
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
  await store.unlockJob(run.jobId, now, run.id);
  await notifyRun(run, (await store.getJob(run.jobId))?.name ?? run.jobId);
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
    const cause = err instanceof Error && err.cause ? err.cause : err;
    const missingFolder = (cause as { statusCode?: number } | null)?.statusCode === 404;
    if (!missingFolder && isAuthError(errorMessage(cause))) {
      await pauseForAuth(store, job, run, message, now);
      return false;
    }
    await failRun(store, run, err, now);
    return false;
  }
  const items: TransferItem[] = [];
  const pending = { scanned: 0, skipped: 0, failed: 0, totalFiles: 0, totalBytes: 0 };
  const flushStats = async () => {
    if (!pending.scanned && !pending.skipped && !pending.failed && !pending.totalFiles && !pending.totalBytes) return;
    await addRunStats(store, run, pending);
    pending.scanned = 0;
    pending.skipped = 0;
    pending.failed = 0;
    pending.totalFiles = 0;
    pending.totalBytes = 0;
  };
  const bucketName = job.targetStorageId === "primary" ? (await ensureOwnerAndBucket()).bucket.name : "";

  for (const meta of page.items) {
    if (job.sourceFolders?.length && !job.sourceFolders.some(folder =>
      isFolderDescendant(meta.path, folder) && isFolderDescendant(sanitizeObjectPath(meta.path), folder)
    )) continue;
    const rel = relativePath(meta.path, job.sourcePrefix);
    if (rel === null || isStateRelPath(rel) || isTrashPath(rel)) {
      pending.skipped += 1;
      continue;
    }
    const targetPath = targetPathForJob(job, meta.path);
    if (!targetPath || isStateEntry(targetPath, job.targetPrefix) || isStateEntry(targetPath)) {
      pending.skipped += 1;
      continue;
    }
    const version = sourceVersionOf(meta);
    const route = JSON.stringify([job.sourceStorageId || "primary", meta.path, job.targetStorageId, targetPath]);
    const itemId = await transferItemId(run.id, route, version);
    if (!isIncluded(meta.path, meta.path.split("/").pop() || "", job.includes)) {
      pending.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    if (isExcluded(meta.path, meta.path.split("/").pop() || "", job.excludes)) {
      pending.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    let destMeta: ObjectMeta | null = null;
    try {
      destMeta = await targetDriver.head(driverPathFor(job.targetStorageId, targetPath, bucketName));
    } catch (err) {
      const message = errorMessage(err);
      if (isAuthError(message)) {
        await store.upsertItems(items);
        await flushStats();
        await pauseForAuth(store, job, run, message, now);
        return false;
      }
      // A single unreadable destination must not drop the rest of this page.
      pending.failed += 1;
      if (run.errors.length < MAX_RUN_ERRORS) {
        run.errors.push({ path: meta.path, message });
      }
      items.push({
        ...baseItem(itemId, run, job, meta, targetPath, version, "failed", now),
        error: message.slice(0, 500),
      });
      continue;
    }

    const previous = run.mode === "incremental" && destMeta ? await store.getSnapshot(job.id, meta.path) : null;
    if ((run.mode === "incremental" && destMeta && previous?.targetPath === targetPath
      && previous.version === version && previous.targetVersion === sourceVersionOf(destMeta))
      || !shouldCopy(job.conflict, meta, destMeta)) {
      pending.skipped += 1;
      items.push(baseItem(itemId, run, job, meta, targetPath, version, "skipped", now));
      continue;
    }
    items.push(baseItem(itemId, run, job, meta, targetPath, version, "pending", now));
  }

  for (const item of items) {
    if (item.status === "pending" || item.status === "failed") {
      pending.totalFiles += 1;
      pending.totalBytes += item.size;
    }
  }
  pending.scanned += job.sourceFolders?.length ? items.length : page.items.length;
  run.cursor = page.nextCursor;
  await store.upsertItems(items);
  await flushStats();
  if (await stopAtCheckpoint(store, run, job)) return false;

  if (page.nextCursor) {
    await store.saveRun(run);
    if (getSyncQueue()) await sendSyncMessage({ type: "scan", runId: run.id });
    return true;
  }

  run.phase = "transfer";
  run.cursor = undefined;
  await store.saveRun(run);

  if (getSyncQueue()) await sendSyncMessage({ type: "batch", runId: run.id, itemIds: [] });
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
  await store.unlockJob(job.id, now, run.id);
  await notifyRun(run, job.name, undefined, true);
}

function driverPathFor(storageId: string, logicalPath: string, bucketName: string) {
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
  bucketName: string,
  userId: string
) {
  const sourceDriverPath = driverPathFor(job.sourceStorageId || "primary", item.sourcePath, bucketName);
  const targetDriverPath = driverPathFor(job.targetStorageId, item.targetPath, bucketName);
  if (item.op === "delete") throw new Error("已阻止：待人工确认的历史删除请求");
  const got = await src.get(sourceDriverPath);
  if (!got) throw new Error("Source object missing");
  if (isStateEntry(item.targetPath, job.targetPrefix) || isStateRelPath(item.sourcePath) || isStateEntry(item.targetPath)) {
    item.status = "skipped";
    item.updatedAt = now;
    await store.updateItem(item);
    return { bytes: 0, warning: null };
  }
  const assertLease = store instanceof R2SyncStore ? () => store.assertWorkerLease() : undefined;
  const commit = job.targetStorageId === "primary"
    ? await prepareSystemWrite({
      bucketName, path: targetDriverPath, userId,
      id: item.id, source: "sync", activityOnly: true,
    }, assertLease)
    : null;
  const verifyContent = job.mode === "transfer" || Boolean(commit);
  const source = verifyContent ? hashTransferBody(got.body) : null;
  const options = { contentType: got.meta.contentType, size: got.meta.size };
  const body = source?.stream ?? got.body;
  if (!commit) await assertLease?.();
  const written = commit ? await commit.put(body, options) : await dst.put(targetDriverPath, body, options);
  const target = commit ? written : await dst.head(targetDriverPath);
  if (!target) throw new Error("Target object missing after write");
  if (target.size !== got.meta.size) throw new Error(`Target size mismatch: ${target.size} != ${got.meta.size}`);
  if (source) {
    const digest = source.digest();
    if (commit) await commit.commit({ ...target, contentType: got.meta.contentType ?? target.contentType }, digest);
    else await assertCopiedContent(dst, { ...target, path: targetDriverPath }, digest);
  }
  const warning = job.mode === "transfer" && job.deleteSource ? SOURCE_RETAINED : null;
  const targetVersion = sourceVersionOf(target);
  await store.saveSnapshot({
    jobId: job.id,
    sourcePath: item.sourcePath,
    targetPath: item.targetPath,
    version: item.sourceVersion,
    targetVersion,
    size: item.size,
    syncedAt: now,
  });
  await store.updateItem({ ...item, status: "done", targetVersion, updatedAt: now, error: warning });
  return { bytes: item.size, warning };
}

async function nextPendingBatch(store: SyncStore, run: SyncRun, now: number, limit = SYNC_BATCH_SIZE) {
  const page = await store.pendingBatch(run.id, limit, now, run.cursor);
  if (!page.items.length && run.cursor !== undefined) return store.pendingBatch(run.id, limit, now);
  return page;
}

export async function processItemBatch(
  store: SyncStore,
  runId: string,
  itemIds?: string[],
  now = Date.now()
) {
  const run = await store.getRun(runId);
  if (!run || !runIsActive(run)) return run;
  const job = await store.getJob(run.jobId);
  if (!job) return run;
  if (!await extendLease(store, run, now) || job.pausedReason || await stopAtCheckpoint(store, run, job)) return run;

  if (!itemIds?.length) {
    const pending = await nextPendingBatch(store, run, now);
    if (!pending.items.length) {
      if (pending.nextAt === undefined) return finalizeRun(store, runId, now, true);
      await queueTransfer(run, store, pending.nextAt);
      return run;
    }
    itemIds = pending.items.map(item => item.id);
  }

  let src: StorageDriver;
  let dst: StorageDriver;
  try {
    src = await resolveDriver(job.sourceStorageId || "primary", false);
    dst = await resolveDriver(job.targetStorageId, true);
  } catch (err) {
    await failRun(store, run, err, now);
    return (await store.getRun(run.id)) || run;
  }

  const owner = (job.sourceStorageId || "primary") === "primary" || job.targetStorageId === "primary"
    ? await ensureOwnerAndBucket() : null;
  for (const id of itemIds) {
    if (await stopAtCheckpoint(store, run, job)) return run;
    const item = await store.getItem(id, runId);
    if (!item || item.runId !== run.id || item.status !== "pending") continue;
    if (item.nextAttemptAt && item.nextAttemptAt > now) {
      continue;
    }
    await store.setCurrentPath(run.id, item.sourcePath);
    let result: Awaited<ReturnType<typeof processItem>> | undefined;
    try {
      result = await processItem(store, item, job, src, dst, now, owner?.bucket.name ?? "", owner?.user.id ?? "");
    } catch (err) {
      const message = errorMessage(err);
      item.attempts += 1;
      const reason = message.slice(0, 500);
      item.error = `${item.sourcePath}: ${reason}`;
      item.updatedAt = now;
      if (isAuthError(message)) {
        await store.updateItem(item);
        await pauseForAuth(store, job, run, message, now);
        return (await store.getRun(run.id)) || run;
      }
      const retries = Math.min(MAX_RETRIES, job.retries ?? 3);
      const status = (err as { statusCode?: number } | null)?.statusCode;
      if (isRetryableError(message, status) && item.attempts <= retries) {
        item.status = "pending";
        item.nextAttemptAt = now + backoffMs(item.attempts - 1);
        await store.updateItem(item);
      } else {
        item.status = "failed";
        item.nextAttemptAt = null;
        await store.updateItem(item);
        await addRunStats(store, run, { failed: 1 });
        if (run.errors.length < MAX_RUN_ERRORS) {
          run.errors.push({ path: item.sourcePath, message: reason });
        }
      }
    } finally {
      await store.setCurrentPath(run.id, null);
    }
    if (result) {
      await addRunStats(store, run, { copied: 1, bytes: result.bytes });
      if (result.warning && run.errors.length < MAX_RUN_ERRORS) {
        run.errors.push({ path: item.sourcePath, message: result.warning });
      }
    }
    run.cursor = id;
    await store.saveRun(run);
  }

  if (await stopAtCheckpoint(store, run, job)) return run;

  const remaining = await nextPendingBatch(store, run, now);
  if (!remaining.items.length && remaining.nextAt === undefined) return finalizeRun(store, runId, now, true);
  await queueTransfer(run, store, remaining.items.length ? undefined : remaining.nextAt,
    remaining.items.map(item => item.id));
  return run;
}

async function queueTransfer(run: SyncRun, store: SyncStore, nextAt?: number, itemIds: string[] = []) {
  if (!getSyncQueue()) return;
  if (nextAt !== undefined && !await extendLease(store, run, nextAt)) return;
  const delaySeconds = nextAt === undefined ? undefined : Math.max(1, Math.ceil((nextAt - Date.now()) / 1000));
  await sendSyncMessage({ type: "batch", runId: run.id, itemIds }, { delaySeconds });
}

function scopedSnapshotFolder(job: SyncJob, sourcePath: string, targetPath: string) {
  const folder = job.sourceFolders?.find(path => isFolderDescendant(sourcePath, path));
  if (!folder || !isFolderDescendant(sanitizeObjectPath(sourcePath), folder)) return;
  // Only snapshots recorded under the current mapping belong to this folder;
  // a pre-change scattered copy is left alone instead of mirror-deleted.
  if (targetPathForJob(job, sourcePath) === targetPath) return folder;
}

export async function previewMirrorDeletes(jobId: string, store?: SyncStore, runId?: string) {
  const s = store ?? requireSyncStore();
  const job = await s.getJob(jobId);
  if (!job) throw httpError(404, "Job not found");
  const run = runId ? await s.getRun(runId) : (await s.listRuns(jobId, 1))[0];
  const source = job.sourceStorageId || "primary";
  const sourceType = source === "primary" ? "r2" : (await resolveDriver(source)).type;
  const completeListing = source === "primary" || sourceType === "s3" || sourceType === "r2";
  const complete = completeListing && run && run.jobId === jobId && (run.phase === "cleanup" || run.phase === "done")
    && run.stats.scanned > 0 && !run.stats.failed && !run.stopRequested
    && !["cancelled", "paused", "failed"].includes(run.status);
  const candidates: string[] = [];
  let canTrash = false;
  let previewLimited = false;
  if (complete) {
    const items = await s.listItems(run.id);
    const wanted = new Set(items.map(item => item.targetPath));
    const scannedFolders = new Set(items.map(item => scopedSnapshotFolder(job, item.sourcePath, item.targetPath)));
    const verifiedFolders = new Set<string>();
    const dst = await resolveDriver(job.targetStorageId, true);
    canTrash = Boolean(dst.trashIfVersion);
    const bucket = job.targetStorageId === "primary" ? (await ensureOwnerAndBucket()).bucket.name : "";
    let checks = 0;
    for (const snapshot of await s.listSnapshots(job.id)) {
      if (wanted.has(snapshot.targetPath) || isStateEntry(snapshot.targetPath, job.targetPrefix) || isStateEntry(snapshot.targetPath) ||
          relativePath(snapshot.targetPath, job.targetPrefix) === null ||
          relativePath(snapshot.sourcePath, job.sourcePrefix) === null) continue;
      const folder = scopedSnapshotFolder(job, snapshot.sourcePath, snapshot.targetPath);
      if (job.sourceFolders?.length && (!folder || !scannedFolders.has(folder))) continue;
      const name = snapshot.sourcePath.split("/").pop() || "";
      if (!isIncluded(snapshot.sourcePath, name, job.includes) || isExcluded(snapshot.sourcePath, name, job.excludes)) continue;
      if (job.targetStorageId !== "primary" && checks >= EXTERNAL_PREVIEW_HEAD_LIMIT) {
        previewLimited = true;
        candidates.length = 0;
        break;
      }
      if (folder && !verifiedFolders.has(folder)) {
        try {
          await checkSyncSourceFolder(source, folder);
        } catch (error) {
          return { candidates: [], count: 0, threshold: job.deleteThreshold ?? 100, allowed: false, reason: errorMessage(error) };
        }
        verifiedFolders.add(folder);
      }
      checks += 1;
      const target = await dst.head(driverPathFor(job.targetStorageId, snapshot.targetPath, bucket));
      if (target && !target.isDir) candidates.push(snapshot.targetPath);
    }
  }
  candidates.sort();
  const threshold = job.deleteThreshold ?? 100;
  const reason = !complete ? "已阻止：缺少本次完整且非空的源扫描"
    : previewLimited ? "已阻止：外部目标待核对的对象过多，需人工处理"
    : candidates.length > threshold && threshold > 0 ? `已阻止：超过删除阈值（threshold ${candidates.length}/${threshold}）`
    : job.deletePolicy === "trash" && !canTrash ? "已阻止：驱动不支持按版本安全回收"
    : job.deletePolicy === "mirror" && candidates.length ? "已阻止：驱动不支持按版本安全删除" : undefined;
  return { candidates, count: candidates.length, threshold, allowed: job.mirrorDeletes === true && !reason, reason };
}

export async function finalizeRun(
  store: SyncStore,
  runId: string,
  now = Date.now(),
  pendingChecked = false
): Promise<SyncRun> {
  const run = await store.getRun(runId);
  if (!run) throw httpError(404, "Run not found");
  if (!runIsActive(run)) return run;
  const job = await store.getJob(run.jobId);
  if (!job) return run;

  if (await stopAtCheckpoint(store, run, job)) return run;
  if (!pendingChecked) {
    const pending = await nextPendingBatch(store, run, now, 1);
    if (pending.items.length || pending.nextAt !== undefined) {
      await queueTransfer(run, store, pending.items.length ? undefined : pending.nextAt);
      return run;
    }
  }

  let blocked = false;
  if (job.mirrorDeletes && (job.deletePolicy === "mirror" || job.deletePolicy === "trash")) {
    if (run.phase !== "cleanup") {
      run.phase = "cleanup";
      await store.saveRun(run);
      // Give mirror checks their own invocation after the final scan or transfer.
      if (await sendSyncMessage({ type: "scan", runId })) return run;
    }
    const preview = await previewMirrorDeletes(job.id, store, run.id);
    if (!preview.allowed) {
      blocked = true;
      run.errors.push({ path: "", message: preview.reason || "已阻止：删除策略不可用" });
    } else if (job.deletePolicy === "trash" && preview.count > 0) {
      const dst = await resolveDriver(job.targetStorageId, true);
      const src = await resolveDriver(job.sourceStorageId || "primary");
      const bucket = (job.sourceStorageId || "primary") === "primary" ? (await ensureOwnerAndBucket()).bucket.name : "";
      const candidates = new Set(preview.candidates);
      for (const snapshot of await store.listSnapshots(job.id)) {
        if (!candidates.has(snapshot.targetPath) || isStateEntry(snapshot.targetPath, job.targetPrefix) || isStateEntry(snapshot.targetPath) ||
          (job.sourceFolders?.length && !scopedSnapshotFolder(job, snapshot.sourcePath, snapshot.targetPath))) continue;
        if (await stopAtCheckpoint(store, run, job)) return run;
        try {
          const sourcePath = driverPathFor(job.sourceStorageId || "primary", snapshot.sourcePath, bucket);
          const target = await dst.head(snapshot.targetPath);
          if (!target?.etag || sourceVersionOf(target) !== snapshot.targetVersion ||
              await src.head(sourcePath) || await stopAtCheckpoint(store, run, job) ||
              !await dst.trashIfVersion?.(snapshot.targetPath, target.etag)) {
            throw new Error("源或目标已变化，需人工处理");
          }
          await store.deleteSnapshot(job.id, snapshot.sourcePath);
          await addRunStats(store, run, { deleted: 1 });
        } catch (error) {
          blocked = true;
          if (run.errors.length < MAX_RUN_ERRORS) run.errors.push({ path: snapshot.targetPath, message: errorMessage(error) });
        }
      }
    }
    if (!runIsActive(run) || await stopAtCheckpoint(store, run, job)) return run;
  }

  run.status = blocked ? "blocked" : run.stats.failed
    ? run.stats.copied || run.stats.deleted
      ? "partial"
      : "failed"
    : run.errors.some(error => !error.message.startsWith("调度异常：")) ? "partial" : "success";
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
    nextRunAt: job.schedule.kind === "manual" ? undefined : nextRunAt(job.schedule, job.schedule.kind === "cron" ? now + 1 : now),
    updatedAt: now,
  };
  await store.saveJob(updated);
  await store.unlockJob(job.id, now, run.id);
  await notifyRun(run, job.name);
  if (run.status === "success") await nudgeAutoclean();
  return (await store.getRun(run.id)) || run;
}

// ---- event ingestion -----------------------------------------------------

function eventPathFor(event: { bucketName: string; path: string }) {
  return withoutBucket(event.path, event.bucketName);
}

function jobMatchesEvent(job: SyncJob, event: { bucketName: string; path: string; previousPath?: string | null }) {
  if ((job.sourceStorageId || "primary") !== "primary") return false;
  if (!job.enabled || !job.eventTrigger) return false;
  const paths = [eventPathFor(event)];
  if (event.previousPath) paths.push(eventPathFor({ ...event, path: event.previousPath }));
  const prefix = sanitizeObjectPath(job.sourcePrefix);
  if (job.sourceFolders?.length) {
    return paths.some(path => job.sourceFolders?.some(folder => path === folder || isFolderDescendant(path, folder)
      || (path && isFolderDescendant(folder, path))));
  }
  return paths.some(path => !prefix || path === prefix || path.startsWith(`${prefix}/`));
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
  const durable = store instanceof R2SyncStore || Boolean(getBlobBinding());
  for (const event of events) {
    const key = `${event.bucketName}\u0000${event.path}`;
    const prev = durable ? undefined : latest.get(key);
    if (prev) {
      merged += 1;
      await markFileEventProcessed(prev.id);
    }
    latest.set(durable ? event.id : key, event);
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
    let waiting = false;
    try {
      for (const job of matching) {
        if (await fileEventDelivery(event.id, job.id)) continue;
        const result = await startSyncRun(job.id, "event", { store, now, eventId: event.id });
        if (!result.skipped) {
          if (!(store instanceof R2SyncStore)) await fileEventDelivery(event.id, job.id, result.run.id);
          started.push(result.run.id);
          fired = true;
        } else if (result.reason !== "accepted") {
          waiting = true;
        }
      }
      if (durable ? !waiting : fired) await markFileEventProcessed(event.id);
      else if (durable && waiting) await markFileEventFailed(event.id, "等待同步任务空闲");
    } catch (err) {
      await markFileEventFailed(event.id, errorMessage(err));
    }
  }
  return { started, postponed, merged };
}

// ---- scheduler tick ------------------------------------------------------

export async function runSchedulerTick(opts: EngineOptions = {}) {
  const now = opts.now ?? Date.now();
  const store = opts.store ?? requireSyncStore();
  await recoverVerifiedSystemWrites();
  await recoverFileEventOutbox();
  await recoverDeadLetterReplays();
  const events = await consumeFileEvents(store, now);
  const bucket = getBlobBinding();
  if (bucket) await archiveOldRecords(bucket, now);
  const recovering = new Set<string>();
  if (getSyncQueue()) {
    const stalled = (await store.listRecentRuns(100, true))
      .filter(run => runIsActive(run) && (run.leaseUntil ?? 0) <= now).slice(0, 10);
    for (const run of stalled) {
      const job = await store.getJob(run.jobId);
      if (!job?.enabled || job.pausedReason || recovering.has(job.id)) continue;
      if (await sendSyncMessage({ type: "scan", runId: run.id })) recovering.add(job.id);
    }
  }
  const due = await store.listDueJobs(now);
  const started: string[] = [];
  for (const job of due.slice(0, 25)) {
    if (recovering.has(job.id)) continue;
    try {
      const result = await startSyncRun(job.id, "schedule", { store, now, inline: opts.inline, dueOnly: true });
      if (!result.skipped) started.push(result.run.id);
    } catch {
      // One broken job must not stop the tick chain or other due jobs.
    }
  }
  if (!opts.queuedTick) await ensureSchedulerTick(store, now);
  return { started, events, due: due.length, recovering: recovering.size };
}

export async function ensureTickChain(store = getSyncStore(), now = Date.now()) {
  if (store) await ensureSchedulerTick(store, now);
}
