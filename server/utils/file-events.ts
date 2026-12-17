import { monotonicFactory } from "ulidx";
import { SCHEMA_VERSION } from "../storage/types";
import { keys } from "../storage/keys";
import { delKey, getJson, getList, setJson } from "../storage/kv";
import { getBlobBinding } from "../sync/runtime";
import { archiveOldRecords } from "../sync/r2-archive";
import {
  findEventByIdempotency,
  hasDelivery,
  listStoredEvents,
  persistFileEvent,
  recordDelivery,
  updateStoredEvent,
} from "../sync/r2-journal";
import {
  clearStoredEvents,
  deleteStoredEvent,
  type ClearResult,
  type DeleteEventResult,
} from "../sync/r2-purge";

const ulid = monotonicFactory();

// Cap on stored file change events. Pending events are never pruned; only
// processed/failed ones are dropped from the tail once the cap is exceeded.
export const FILE_EVENTS_MAX = 500;

export type FileEventOp = "put" | "mkdir" | "delete" | "move" | "copy" | "rename";

export type FileEventStatus = "pending" | "processed" | "failed";

export type FileEvent = {
  schemaVersion: number;
  id: string;
  idempotencyKey: string;
  op: FileEventOp;
  source: string;
  storageName?: string;
  bucketName: string;
  path: string;
  previousPath?: string | null;
  fileId?: string | null;
  size?: number | null;
  userId?: string | null;
  createdAt: number;
  status: FileEventStatus;
  attempts: number;
  processedAt?: number | null;
  lastError?: string | null;
};

export function fileEventIdempotencyKey(input: {
  op: FileEventOp;
  bucketName: string;
  path: string;
  version: string | number;
}) {
  return `${input.op}:${input.bucketName}:${input.path}:${input.version}`;
}

type FileEventListener = (event: FileEvent) => void | Promise<void>;

const fileEventListeners = new Set<FileEventListener>();

/**
 * Register a best-effort observer for newly persisted file events. Listening
 * must never make a successful write fail, so listener errors are swallowed.
 */
export function onFileEvent(listener: FileEventListener) {
  fileEventListeners.add(listener);
  return () => fileEventListeners.delete(listener);
}

async function notifyFileEvent(event: FileEvent) {
  for (const listener of fileEventListeners) {
    try {
      await listener(event);
    } catch {
      // Observers are advisory; the event itself is already persisted.
    }
  }
}

/**
 * Persist a file change event after a successful write.
 * `version` must identify the concrete stored state (e.g. `fileId:updatedAt`
 * or the delete timestamp) so that replaying the same logical write is a
 * no-op instead of a duplicate event.
 */
export async function recordFileEvent(input: {
  op: FileEventOp;
  source: string;
  storageName?: string;
  bucketName: string;
  path: string;
  version: string | number;
  activityOnly?: boolean;
  previousPath?: string | null;
  fileId?: string | null;
  size?: number | null;
  userId?: string | null;
}): Promise<FileEvent> {
  const idempotencyKey = fileEventIdempotencyKey(input);
  const bucket = getBlobBinding();
  if (bucket) {
    const existing = await findEventByIdempotency(bucket, idempotencyKey);
    if (existing) return existing;
  } else {
    const existingId = await getJson<string>(keys.fileEventIdem(idempotencyKey));
    if (existingId) {
      const existing = await getJson<FileEvent>(keys.fileEvent(existingId));
      if (existing) return existing;
      await delKey(keys.fileEventIdem(idempotencyKey));
    }
  }

  const event: FileEvent = {
    schemaVersion: SCHEMA_VERSION,
    id: ulid() as string,
    idempotencyKey,
    op: input.op,
    source: input.source,
    storageName: input.storageName,
    bucketName: input.bucketName,
    path: input.path,
    previousPath: input.previousPath ?? null,
    fileId: input.fileId ?? null,
    size: input.size ?? null,
    userId: input.userId ?? null,
    createdAt: Date.now(),
    status: input.activityOnly ? "processed" : "pending",
    attempts: 0,
  };
  if (bucket) {
    const persisted = await persistFileEvent(bucket, event);
    if (persisted.id === event.id && !input.activityOnly) await notifyFileEvent(event);
    return persisted;
  }
  await setJson(keys.fileEvent(event.id), event);
  await setJson(keys.fileEventIdem(idempotencyKey), event.id);

  const ids = await getList(keys.fileEvents());
  let all = [event.id, ...ids.filter((id) => id !== event.id)];
  if (all.length > FILE_EVENTS_MAX) {
    const overflow = all.splice(all.length - (all.length - FILE_EVENTS_MAX));
    const kept: string[] = [];
    for (const candidate of overflow) {
      const rec = await getJson<FileEvent>(keys.fileEvent(candidate));
      if (rec && rec.status === "pending") {
        kept.push(candidate);
        continue;
      }
      await delKey(keys.fileEvent(candidate));
      if (rec?.idempotencyKey) await delKey(keys.fileEventIdem(rec.idempotencyKey));
    }
    all = [...all, ...kept];
  }
  await setJson(keys.fileEvents(), all);
  if (!input.activityOnly) await notifyFileEvent(event);
  return event;
}

export async function fileEventDelivery(eventId: string, jobId: string, runId?: string) {
  const bucket = getBlobBinding();
  if (!bucket) return false;
  if (runId) return recordDelivery(bucket, eventId, jobId, runId);
  return hasDelivery(bucket, eventId, jobId);
}

export async function pruneProcessedFileEvents(now: number) {
  const bucket = getBlobBinding();
  if (!bucket) return;
  await archiveOldRecords(bucket, now);
}

async function fetchEvents(ids: string[]): Promise<FileEvent[]> {
  const events: FileEvent[] = [];
  for (const id of ids) {
    const rec = await getJson<FileEvent>(keys.fileEvent(id));
    if (rec) events.push(rec);
  }
  return events;
}

export async function listFileEvents(opts?: {
  status?: FileEventStatus;
  limit?: number;
  newestFirst?: boolean;
}): Promise<FileEvent[]> {
  const bucket = getBlobBinding();
  if (bucket) {
    return listStoredEvents(bucket, {
      status: opts?.status,
      limit: opts?.limit ?? FILE_EVENTS_MAX,
      newestFirst: opts?.newestFirst,
    });
  }
  const ids = await getList(keys.fileEvents());
  const selected = opts?.newestFirst && !opts.status && opts.limit ? ids.slice(0, opts.limit) : ids;
  const events = (await fetchEvents(selected))
    .filter((event) => !opts?.status || event.status === opts.status)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (opts?.newestFirst) events.reverse();
  return opts?.limit ? events.slice(0, opts.limit) : events;
}

// Unprocessed (pending or failed) events, oldest first — the replay queue.
export async function listPendingFileEvents(limit?: number): Promise<FileEvent[]> {
  const bucket = getBlobBinding();
  if (bucket) return listStoredEvents(bucket, { pending: true, limit: limit ?? FILE_EVENTS_MAX });
  const ids = await getList(keys.fileEvents());
  const events = (await fetchEvents(ids))
    .filter((event) => event.status !== "processed")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return limit ? events.slice(0, limit) : events;
}

export async function markFileEventProcessed(id: string): Promise<FileEvent | null> {
  const bucket = getBlobBinding();
  if (bucket) return updateStoredEvent(bucket, id, "processed");
  const event = await getJson<FileEvent>(keys.fileEvent(id));
  if (!event) return null;
  const next: FileEvent = {
    ...event,
    status: "processed",
    attempts: event.attempts + 1,
    processedAt: Date.now(),
    lastError: null,
  };
  await setJson(keys.fileEvent(id), next);
  return next;
}

export async function markFileEventFailed(
  id: string,
  message: string
): Promise<FileEvent | null> {
  const bucket = getBlobBinding();
  if (bucket) return updateStoredEvent(bucket, id, "failed", message);
  const event = await getJson<FileEvent>(keys.fileEvent(id));
  if (!event) return null;
  const next: FileEvent = {
    ...event,
    status: "failed",
    attempts: event.attempts + 1,
    lastError: message.slice(0, 500),
  };
  await setJson(keys.fileEvent(id), next);
  return next;
}

export async function deleteFileEvent(id: string): Promise<DeleteEventResult> {
  const bucket = getBlobBinding();
  if (bucket) return deleteStoredEvent(bucket, id);
  const event = await getJson<FileEvent>(keys.fileEvent(id));
  if (!event) return "not-found";
  if (event.status === "pending") return "pending";
  await delKey(keys.fileEvent(id));
  if (event.idempotencyKey) await delKey(keys.fileEventIdem(event.idempotencyKey));
  const ids = await getList(keys.fileEvents());
  await setJson(keys.fileEvents(), ids.filter(candidate => candidate !== id));
  return "deleted";
}

export async function clearFileEvents(): Promise<ClearResult> {
  const bucket = getBlobBinding();
  if (bucket) return clearStoredEvents(bucket);
  const ids = await getList(keys.fileEvents());
  const events = await fetchEvents(ids);
  const keptIds: string[] = [];
  let deleted = 0;
  for (const event of events) {
    if (event.status === "pending") {
      keptIds.push(event.id);
      continue;
    }
    await delKey(keys.fileEvent(event.id));
    if (event.idempotencyKey) await delKey(keys.fileEventIdem(event.idempotencyKey));
    deleted += 1;
  }
  await setJson(keys.fileEvents(), keptIds);
  return { deleted, kept: keptIds.length };
}
