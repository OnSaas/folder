import type { TransferItem } from "../storage/types";
import { deletePrefix, listAll, readJson, type FolderBucket } from "./r2-bucket";
import {
  type DeadLetterDocument,
  type IdemPointer,
  type RunDocument,
  type StoredFileEvent,
  deadLetterKey,
  eventIdemKey,
  eventKey,
  runKey,
  safeObjectId,
  statsPrefix,
} from "./r2-layout";

export const ACTIVE_RUN = new Set(["queued", "running"]);
export const CLEANABLE_ITEM = new Set(["done", "skipped"]);
export const RUN_FILE = /^\.folder\/sync\/runs\/[^/]+\.json$/;
export const EVENT_FILE = /^\.folder\/events\/[^/]+\.json$/;
export const ITEM_FILE = /^\.folder\/sync\/items\/[^/]+\/[^/]+\.json$/;
export const DEAD_FILE = /^\.folder\/sync\/dead-letters\/[^/]+\.json$/;
export const ARCHIVE_MONTH = /^\.folder\/archive\/\d{4}-\d{2}\//;
export const ARCHIVE_EVENT = /^\.folder\/archive\/\d{4}-\d{2}\/events\/[^/]+\.json$/;
export const ARCHIVE_ITEM = /^\.folder\/archive\/\d{4}-\d{2}\/sync\/items\/[^/]+\/[^/]+\.json$/;
export const ARCHIVE_DEAD = /^\.folder\/archive\/\d{4}-\d{2}\/sync\/dead-letters\/[^/]+\.json$/;
export const ARCHIVE_RUN = /^\.folder\/archive\/\d{4}-\d{2}\/sync\/runs\/[^/]+\.json$/;

export type DeleteRunResult = "deleted" | "not-found" | "active";
export type DeleteEventResult = "deleted" | "not-found" | "pending";
export type ClearResult = { deleted: number; kept: number };

export async function readDoc<T>(bucket: FolderBucket, key: string): Promise<T | null> {
  try {
    return (await readJson<T>(bucket, key))?.value ?? null;
  } catch {
    return null;
  }
}

export async function keysMatching(bucket: FolderBucket, prefix: string, pattern: RegExp) {
  const keys: string[] = [];
  for (const object of await listAll(bucket, prefix)) {
    if (object.key && pattern.test(object.key)) keys.push(object.key);
  }
  return keys;
}

export async function archivedRest(bucket: FolderBucket, rest: string) {
  const suffix = `/${rest}`;
  const found: string[] = [];
  for (const key of await keysMatching(bucket, ".folder/archive/", ARCHIVE_MONTH)) {
    if (key.endsWith(suffix)) found.push(key);
  }
  return found;
}

export async function archivedPrefix(bucket: FolderBucket, fragment: string) {
  return (await keysMatching(bucket, ".folder/archive/", ARCHIVE_MONTH))
    .filter(key => key.includes(fragment));
}

export async function removeKey(bucket: FolderBucket, key: string) {
  if (await bucket.head(key)) await bucket.delete(key);
}

export async function deleteLiveAndArchive(bucket: FolderBucket, liveKey: string) {
  const rest = liveKey.startsWith(".folder/") ? liveKey.slice(".folder/".length) : liveKey;
  let removed = 0;
  if (await bucket.head(liveKey)) {
    await bucket.delete(liveKey);
    removed += 1;
  }
  for (const key of await archivedRest(bucket, rest)) {
    await bucket.delete(key);
    removed += 1;
  }
  return removed;
}

/**
 * Delete every record owned by one run. Autoclean passes only done/skipped
 * items and leaves dead letters to its own pass; manual deletion removes every
 * item of the finished run and its dead letters as well.
 */
export async function purgeRunTree(
  bucket: FolderBucket,
  id: string,
  options: { itemStatuses?: ReadonlySet<string>; removeDeadLetters?: boolean } = {},
) {
  const objectId = safeObjectId(id);
  let removed = 0;
  const itemKeys = new Set([
    ...await keysMatching(bucket, `.folder/sync/items/${objectId}/`, /\.json$/),
    ...await archivedPrefix(bucket, `/sync/items/${objectId}/`),
  ]);
  for (const key of itemKeys) {
    if (options.itemStatuses) {
      const item = await readDoc<TransferItem>(bucket, key);
      if (!item || !options.itemStatuses.has(item.status)) continue;
    }
    await removeKey(bucket, key);
    removed += 1;
  }
  await deletePrefix(bucket, statsPrefix(id));
  for (const key of await archivedPrefix(bucket, `/sync/runs/${objectId}/stats/`)) {
    await removeKey(bucket, key);
  }
  if (options.removeDeadLetters) {
    const deadIds = new Set<string>();
    for (const key of [
      ...await keysMatching(bucket, ".folder/sync/dead-letters/", DEAD_FILE),
      ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_DEAD),
    ]) {
      const doc = await readDoc<DeadLetterDocument>(bucket, key);
      if (doc?.runId === id) deadIds.add(doc.id);
    }
    for (const deadId of deadIds) {
      removed += await deleteLiveAndArchive(bucket, deadLetterKey(deadId));
    }
  }
  removed += await deleteLiveAndArchive(bucket, runKey(id));
  return removed;
}

/** Delete one event with its deliveries, idempotency pointer, and archive copy. */
export async function purgeEventTree(bucket: FolderBucket, id: string) {
  const objectId = safeObjectId(id);
  let removed = 0;
  await deletePrefix(bucket, `.folder/events/${objectId}/deliveries/`);
  for (const key of await archivedPrefix(bucket, `/events/${objectId}/deliveries/`)) {
    await removeKey(bucket, key);
    removed += 1;
  }
  const event = await findStoredEvent(bucket, id);
  if (event?.idempotencyKey) {
    await removeKey(bucket, eventIdemKey(event.idempotencyKey));
  } else if (event) {
    for (const object of await listAll(bucket, ".folder/events/idem/")) {
      if (!object.key) continue;
      const pointer = await readDoc<IdemPointer>(bucket, object.key);
      if (pointer?.eventId === id) await removeKey(bucket, object.key);
    }
  }
  removed += await deleteLiveAndArchive(bucket, eventKey(id));
  return removed;
}

export async function findStoredEvent(bucket: FolderBucket, id: string): Promise<StoredFileEvent | null> {
  const live = await readDoc<StoredFileEvent>(bucket, eventKey(id));
  if (live) return live;
  const copies = await archivedRest(bucket, eventKey(id).slice(".folder/".length));
  for (const key of copies) {
    const doc = await readDoc<StoredFileEvent>(bucket, key);
    if (doc) return doc;
  }
  return null;
}

export async function findRunStatus(bucket: FolderBucket, id: string): Promise<string | null> {
  const live = await readDoc<RunDocument>(bucket, runKey(id));
  if (live?.id === id) return String(live.status || "");
  for (const key of await archivedRest(bucket, runKey(id).slice(".folder/".length))) {
    const doc = await readDoc<RunDocument>(bucket, key);
    if (doc?.id === id) return String(doc.status || "");
  }
  return null;
}

export async function listRunStatuses(bucket: FolderBucket) {
  const rows = new Map<string, { id: string; status: string }>();
  const keys = [
    ...await keysMatching(bucket, ".folder/sync/runs/", RUN_FILE),
    ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_RUN),
  ];
  for (const key of keys) {
    const doc = await readDoc<RunDocument>(bucket, key);
    if (doc?.id && !rows.has(doc.id)) {
      rows.set(doc.id, { id: doc.id, status: String(doc.status || "") });
    }
  }
  return [...rows.values()];
}

export async function deleteStoredRun(bucket: FolderBucket, id: string): Promise<DeleteRunResult> {
  const status = await findRunStatus(bucket, id);
  if (status === null) return "not-found";
  if (ACTIVE_RUN.has(status)) return "active";
  await purgeRunTree(bucket, id, { removeDeadLetters: true });
  return "deleted";
}

export async function clearStoredRuns(bucket: FolderBucket): Promise<ClearResult> {
  let deleted = 0;
  let kept = 0;
  for (const row of await listRunStatuses(bucket)) {
    if (ACTIVE_RUN.has(row.status)) {
      kept += 1;
      continue;
    }
    await purgeRunTree(bucket, row.id, { removeDeadLetters: true });
    deleted += 1;
  }
  return { deleted, kept };
}

export async function deleteStoredEvent(bucket: FolderBucket, id: string): Promise<DeleteEventResult> {
  const event = await findStoredEvent(bucket, id);
  if (!event) return "not-found";
  if (event.status === "pending") return "pending";
  await purgeEventTree(bucket, id);
  return "deleted";
}

export async function clearStoredEvents(bucket: FolderBucket): Promise<ClearResult> {
  const rows = new Map<string, { id: string; status: string }>();
  for (const key of [
    ...await keysMatching(bucket, ".folder/events/", EVENT_FILE),
    ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_EVENT),
  ]) {
    const doc = await readDoc<StoredFileEvent>(bucket, key);
    if (doc?.id && !rows.has(doc.id)) {
      rows.set(doc.id, { id: doc.id, status: String(doc.status || "") });
    }
  }
  let deleted = 0;
  let kept = 0;
  for (const row of rows.values()) {
    if (row.status === "pending") {
      kept += 1;
      continue;
    }
    await purgeEventTree(bucket, row.id);
    deleted += 1;
  }
  return { deleted, kept };
}
