import { listAll, pause, putJson, readJson, type FolderBucket } from "./r2-bucket";
import {
  ARCHIVE_AGE_MS,
  ARCHIVE_BATCH,
  ETAG_RETRY_LIMIT,
  type DeadLetterDocument,
  type JobLockDocument,
  type RunDocument,
  type StoredFileEvent,
  type TransferItem,
  archiveKey,
  archiveLockKey,
  itemsPrefix,
  monthOf,
  runKey,
} from "./r2-layout";

const RUN_FILE = /^\.folder\/sync\/runs\/[^/]+\.json$/;
const EVENT_FILE = /^\.folder\/events\/[^/]+\.json$/;

function active(status: string) {
  return status === "queued" || status === "running";
}

async function takeArchiveLock(bucket: FolderBucket, now: number) {
  const key = archiveLockKey();
  const token = crypto.randomUUID();
  const until = now + 60_000;
  for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
    const current = await readJson<JobLockDocument>(bucket, key);
    if (current && !current.value.released && current.value.until > now) return null;
    const written = await putJson(bucket, key, {
      token, until, jobId: "archive",
    } satisfies JobLockDocument, current ? current.etag : "*");
    if (written) {
      const check = await readJson<JobLockDocument>(bucket, key);
      return check?.value.token === token ? token : null;
    }
    if (attempt < ETAG_RETRY_LIMIT) await pause(attempt);
  }
  return null;
}

async function releaseArchiveLock(bucket: FolderBucket, token: string) {
  const key = archiveLockKey();
  const current = await readJson<JobLockDocument>(bucket, key);
  if (!current || current.value.token !== token) return;
  const released = await putJson(bucket, key, { ...current.value, until: 0, released: true }, current.etag);
  if (!released) return;
  const again = await readJson<JobLockDocument>(bucket, key);
  if (again?.value.token === token && again.value.released && again.etag === released) {
    await bucket.delete(key);
  }
}

async function moveLive(bucket: FolderBucket, key: string, at: number) {
  const live = await readJson<unknown>(bucket, key);
  if (!live) return false;
  const dest = archiveKey(key, monthOf(at));
  const existing = await readJson<unknown>(bucket, dest);
  let createdArchive = false;
  if (!existing) {
    const written = await putJson(bucket, dest, live.value, "*");
    if (!written) return false;
    createdArchive = true;
  } else if (JSON.stringify(existing.value) !== JSON.stringify(live.value)) {
    return false;
  }
  const again = await readJson<unknown>(bucket, key);
  if (!again) {
    // Autoclean, or another delete, won while the copy was written.
    await bucket.delete(dest);
    return false;
  }
  if (again.etag !== live.etag || JSON.stringify(again.value) !== JSON.stringify(live.value)) {
    if (createdArchive) await bucket.delete(dest);
    return false;
  }
  await bucket.delete(key);
  return true;
}

/**
 * Move aged transfer items, processed file events, and finished dead letters
 * into `.folder/archive/yyyy-mm/`. One lock, at most ARCHIVE_BATCH objects.
 * Run bodies, stats events, and idempotency pointers stay live.
 */
export async function archiveOldRecords(bucket: FolderBucket, now = Date.now()) {
  const token = await takeArchiveLock(bucket, now);
  if (!token) return 0;
  try {
    const cutoff = now - ARCHIVE_AGE_MS;
    let moved = 0;
    const room = () => ARCHIVE_BATCH - moved;
    if (room() > 0) moved += await archiveItems(bucket, cutoff, room());
    if (room() > 0) moved += await archiveEvents(bucket, cutoff, room());
    if (room() > 0) moved += await archiveDeadLetters(bucket, cutoff, room());
    return moved;
  } finally {
    await releaseArchiveLock(bucket, token);
  }
}

async function archiveItems(bucket: FolderBucket, cutoff: number, limit: number) {
  const runs: RunDocument[] = [];
  for (const object of await listAll(bucket, ".folder/sync/runs/")) {
    if (!object.key || !RUN_FILE.test(object.key)) continue;
    const doc = await readJson<RunDocument>(bucket, object.key);
    if (!doc || active(doc.value.status)) continue;
    if ((doc.value.finishedAt ?? doc.value.startedAt) >= cutoff) continue;
    runs.push(doc.value);
  }
  let moved = 0;
  for (const run of runs) {
    if (moved >= limit) break;
    const prefix = itemsPrefix(run.id);
    for (const object of await listAll(bucket, prefix)) {
      if (moved >= limit) break;
      if (!object.key?.endsWith(".json")) continue;
      const item = await readJson<TransferItem>(bucket, object.key);
      if (item && await moveLive(bucket, object.key, item.value.updatedAt || run.finishedAt || run.startedAt)) moved += 1;
    }
  }
  return moved;
}

async function archiveEvents(bucket: FolderBucket, cutoff: number, limit: number) {
  let moved = 0;
  for (const object of await listAll(bucket, ".folder/events/")) {
    if (moved >= limit) break;
    if (!object.key || !EVENT_FILE.test(object.key)) continue;
    const event = await readJson<StoredFileEvent>(bucket, object.key);
    if (!event || event.value.status !== "processed") continue;
    const processedAt = event.value.processedAt ?? event.value.createdAt;
    if (event.value.createdAt >= cutoff || processedAt >= cutoff) continue;
    if (await moveLive(bucket, object.key, processedAt)) moved += 1;
  }
  return moved;
}

async function archiveDeadLetters(bucket: FolderBucket, cutoff: number, limit: number) {
  let moved = 0;
  for (const object of await listAll(bucket, ".folder/sync/dead-letters/")) {
    if (moved >= limit) break;
    if (!object.key?.endsWith(".json")) continue;
    const letter = await readJson<DeadLetterDocument>(bucket, object.key);
    if (!letter) continue;
    const doc = letter.value;
    const replayed = doc.replayedAt != null && doc.replayedAt < cutoff;
    let expired = false;
    if (!replayed && doc.createdAt < cutoff) {
      const run = doc.runId ? await readJson<RunDocument>(bucket, runKey(doc.runId)) : null;
      expired = !run || !active(run.value.status);
    }
    if (!replayed && !expired) continue;
    if (await moveLive(bucket, object.key, doc.replayedAt ?? doc.createdAt)) moved += 1;
  }
  return moved;
}
