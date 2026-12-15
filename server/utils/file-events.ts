import { monotonicFactory } from "ulidx";
import { SCHEMA_VERSION } from "../storage/types";
import { keys } from "../storage/keys";
import { delKey, getJson, getList, listKeys, setJson } from "../storage/kv";

import { getD1Binding } from "../sync/runtime";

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
  const db = getD1Binding();
  const existingId = db ? null : await getJson<string>(keys.fileEventIdem(idempotencyKey));
  if (existingId) {
    const existing = await getJson<FileEvent>(keys.fileEvent(existingId));
    if (existing) return existing;
    // Index survived a prune but the event is gone; fall through and re-record.
    await delKey(keys.fileEventIdem(idempotencyKey));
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
  if (db) {
    await insertD1Event(db, event);
    const saved = await db.prepare("SELECT payload FROM file_events WHERE idempotency_key = ?")
      .bind(event.idempotencyKey).first<{ payload: string }>();
    if (!saved) throw new Error("File event was not persisted");
    const persisted = JSON.parse(saved.payload) as FileEvent;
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

type EventDatabase = NonNullable<ReturnType<typeof getD1Binding>>;

async function insertD1Event(db: EventDatabase, event: FileEvent) {
  await db.prepare(`INSERT INTO file_events (id, idempotency_key, payload, status, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`)
    .bind(event.id, event.idempotencyKey, JSON.stringify(event), event.status, event.createdAt).run();
}

export async function importLegacyFileEvents() {
  const db = getD1Binding();
  if (!db) return 0;
  const ids = await listKeys(keys.fileEvent(""));
  let count = 0;
  for (const key of ids) {
    const event = await getJson<FileEvent>(key);
    if (!event) continue;
    await insertD1Event(db, event);
    count += 1;
  }
  return count;
}

export async function fileEventDelivery(eventId: string, jobId: string, runId?: string) {
  const db = getD1Binding();
  if (!db) return false;
  if (runId) {
    await db.prepare("INSERT INTO file_event_deliveries (event_id, job_id, run_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
      .bind(eventId, jobId, runId).run();
    return true;
  }
  return Boolean(await db.prepare("SELECT 1 FROM file_event_deliveries WHERE event_id = ? AND job_id = ?")
    .bind(eventId, jobId).first());
}

export async function pruneProcessedFileEvents(now: number) {
  const db = getD1Binding();
  if (!db) return;
  await db.prepare(`DELETE FROM file_events WHERE id IN (
    SELECT id FROM file_events WHERE status = 'processed'
      AND created_at < ? AND COALESCE(json_extract(payload, '$.processedAt'), created_at) < ?
    ORDER BY created_at LIMIT 100
  )`).bind(now - 30 * 86_400_000, now - 30 * 86_400_000).run();
}

async function updateD1Event(id: string, status: FileEventStatus, message?: string) {
  const db = getD1Binding();
  if (!db) return null;
  const now = Date.now();
  const updated = await db.prepare(`UPDATE file_events SET status = ?,
    payload = json_set(payload, '$.status', ?, '$.attempts', json_extract(payload, '$.attempts') + 1,
      '$.processedAt', ?, '$.lastError', ?), retry_at = ?
    WHERE id = ? AND status != 'processed' RETURNING payload`)
    .bind(status, status, status === "processed" ? now : null, message?.slice(0, 500) ?? null,
      status === "failed" ? now + 60_000 : 0, id).first<{ payload: string }>();
  return updated ? JSON.parse(updated.payload) as FileEvent : null;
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
  const db = getD1Binding();
  if (db) {
    const records = await db.prepare(`SELECT payload FROM file_events
      WHERE (? IS NULL OR status = ?) ORDER BY id ${opts?.newestFirst ? "DESC" : "ASC"} LIMIT ?`)
      .bind(opts?.status ?? null, opts?.status ?? null, opts?.limit ?? FILE_EVENTS_MAX)
      .all<{ payload: string }>();
    return (records.results ?? []).map(row => JSON.parse(row.payload) as FileEvent);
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
  const db = getD1Binding();
  if (db) {
    const records = await db.prepare(`SELECT payload FROM file_events
      WHERE status IN ('pending', 'failed') AND retry_at <= ? ORDER BY id LIMIT ?`)
      .bind(Date.now(), limit ?? FILE_EVENTS_MAX).all<{ payload: string }>();
    return (records.results ?? []).map(row => JSON.parse(row.payload) as FileEvent);
  }
  const ids = await getList(keys.fileEvents());
  const events = (await fetchEvents(ids))
    .filter((event) => event.status !== "processed")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return limit ? events.slice(0, limit) : events;
}

export async function markFileEventProcessed(id: string): Promise<FileEvent | null> {
  if (getD1Binding()) return updateD1Event(id, "processed");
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
  if (getD1Binding()) return updateD1Event(id, "failed", message);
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
