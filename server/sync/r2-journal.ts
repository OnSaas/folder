import type { SyncJob } from "../storage/types";
import type { FileEvent } from "../utils/file-events";
import { listAll, mutateJson, putJson, readJson, type FolderBucket } from "./r2-bucket";
import {
  type DeadLetterDocument,
  type DeliveryDocument,
  type IdemPointer,
  type OutboxDocument,
  type RunDocument,
  type StoredFileEvent,
  type WriteLogDocument,
  deadLetterKey,
  deliveryKey,
  eventIdemKey,
  eventKey,
  jobConfiguration,
  jobKey,
  outboxKey,
  runKey,
  safeObjectId,
  writeLogKey,
} from "./r2-layout";

const EVENT_FILE = /^\.folder\/events\/[^/]+\.json$/;
const RUN_FILE = /^\.folder\/sync\/runs\/[^/]+\.json$/;

function toEvent(stored: StoredFileEvent): FileEvent {
  const { retryAt: _retryAt, ...event } = stored;
  return event;
}

export async function readStoredEvent(bucket: FolderBucket, id: string): Promise<StoredFileEvent | null> {
  const live = await readJson<StoredFileEvent>(bucket, eventKey(id));
  if (live) return live.value;
  const needle = `/events/${safeObjectId(id)}.json`;
  const archived = (await listAll(bucket, ".folder/archive/")).find(object =>
    object.key?.endsWith(needle) && !object.key.includes("/deliveries/"));
  if (!archived?.key) return null;
  return (await readJson<StoredFileEvent>(bucket, archived.key))?.value ?? null;
}

export async function findEventByIdempotency(bucket: FolderBucket, idempotencyKey: string): Promise<FileEvent | null> {
  const pointer = await readJson<IdemPointer>(bucket, eventIdemKey(idempotencyKey));
  if (!pointer) return null;
  const stored = await readStoredEvent(bucket, pointer.value.eventId);
  return stored ? toEvent(stored) : null;
}

export async function persistFileEvent(bucket: FolderBucket, event: FileEvent): Promise<FileEvent> {
  const stored: StoredFileEvent = {
    ...event,
    retryAt: event.status === "failed" ? event.createdAt + 60_000 : 0,
  };
  const pointerKey = eventIdemKey(event.idempotencyKey);
  const created = await putJson(bucket, pointerKey, {
    eventId: event.id,
    idempotencyKey: event.idempotencyKey,
  } satisfies IdemPointer, "*");
  if (!created) {
    const existingPointer = await readJson<IdemPointer>(bucket, pointerKey);
    if (!existingPointer) throw new Error("File event was not persisted");
    const existing = await readStoredEvent(bucket, existingPointer.value.eventId);
    if (existing) return toEvent(existing);
    const restored: StoredFileEvent = { ...stored, id: existingPointer.value.eventId };
    await putJson(bucket, eventKey(restored.id), restored, "*");
    const again = await readStoredEvent(bucket, restored.id);
    if (!again) throw new Error("File event was not persisted");
    return toEvent(again);
  }
  const body = await putJson(bucket, eventKey(event.id), stored, "*");
  if (!body) {
    const existing = await readStoredEvent(bucket, event.id);
    if (!existing) throw new Error("File event was not persisted");
    return toEvent(existing);
  }
  return event;
}

export async function listStoredEvents(bucket: FolderBucket, opts?: {
  status?: FileEvent["status"];
  pending?: boolean;
  limit?: number;
  newestFirst?: boolean;
}): Promise<FileEvent[]> {
  const limit = opts?.limit == null ? Infinity : Math.trunc(opts.limit);
  if (limit === 0 || Number.isNaN(limit)) return [];
  const objects = await listAll(bucket, ".folder/events/", { delimiter: "/" });
  const ordered: { key: string; id: string; event?: StoredFileEvent }[] = [];
  for (const { key } of objects) {
    if (!key || !EVENT_FILE.test(key)) continue;
    const id = key.slice(".folder/events/".length, -".json".length);
    if (/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)) {
      ordered.push({ key, id });
    } else {
      // A migrated event can have an ID that safeObjectId encoded in the key.
      const doc = await readJson<StoredFileEvent>(bucket, key);
      if (doc) ordered.push({ key, id: doc.value.id, event: doc.value });
    }
  }
  ordered.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (opts?.newestFirst) ordered.reverse();

  const now = Date.now();
  const selected: FileEvent[] = [];
  for (const { key, event: legacy } of ordered) {
    const event = legacy ?? (await readJson<StoredFileEvent>(bucket, key))?.value;
    if (!event) continue;
    if (opts?.pending) {
      if ((event.status !== "pending" && event.status !== "failed") || !(event.retryAt <= now)) continue;
    } else if (opts?.status && event.status !== opts.status) {
      continue;
    }
    selected.push(toEvent(event));
    if (selected.length === limit) break;
  }
  return limit < 0 ? selected.slice(0, limit) : selected;
}

export async function updateStoredEvent(
  bucket: FolderBucket,
  id: string,
  status: FileEvent["status"],
  message?: string,
): Promise<FileEvent | null> {
  let updated: FileEvent | null = null;
  const result = await mutateJson<StoredFileEvent>(bucket, eventKey(id), current => {
    if (!current || current.value.status === "processed") return "skip";
    const now = Date.now();
    const next: StoredFileEvent = {
      ...current.value,
      status,
      attempts: current.value.attempts + 1,
      processedAt: status === "processed" ? now : null,
      lastError: message?.slice(0, 500) ?? null,
      retryAt: status === "failed" ? now + 60_000 : 0,
    };
    updated = toEvent(next);
    return { create: false, value: next };
  });
  return result === "ok" ? updated : null;
}

export async function recordDelivery(bucket: FolderBucket, eventId: string, jobId: string, runId: string) {
  const key = deliveryKey(eventId, jobId);
  const body: DeliveryDocument = { eventId, jobId, runId };
  const written = await putJson(bucket, key, body, "*");
  if (written) return true;
  return Boolean(await readJson<DeliveryDocument>(bucket, key));
}

export async function hasDelivery(bucket: FolderBucket, eventId: string, jobId: string) {
  return Boolean(await readJson<DeliveryDocument>(bucket, deliveryKey(eventId, jobId)));
}

export async function insertOutbox(bucket: FolderBucket, id: string, payload: string, retryAt: number) {
  await putJson(bucket, outboxKey(id), { id, payload, committed: 0, retryAt } satisfies OutboxDocument, "*");
}

export async function markOutboxCommitted(bucket: FolderBucket, id: string) {
  await mutateJson<OutboxDocument>(bucket, outboxKey(id), current => {
    if (!current) return "skip";
    return { create: false, value: { ...current.value, committed: 1 } };
  });
}

export async function deleteOutbox(bucket: FolderBucket, id: string) {
  await bucket.delete(outboxKey(id));
}

export async function delayOutbox(bucket: FolderBucket, id: string, retryAt: number) {
  await mutateJson<OutboxDocument>(bucket, outboxKey(id), current => {
    if (!current) return "skip";
    return { create: false, value: { ...current.value, retryAt } };
  });
}

export async function listDueOutbox(bucket: FolderBucket, now: number, limit: number) {
  const objects = await listAll(bucket, ".folder/outbox/");
  const docs: OutboxDocument[] = [];
  for (const object of objects) {
    if (!object.key?.endsWith(".json")) continue;
    const doc = await readJson<OutboxDocument>(bucket, object.key);
    if (doc && doc.value.retryAt <= now) docs.push(doc.value);
  }
  return docs.sort((a, b) => a.retryAt - b.retryAt).slice(0, limit);
}

export async function insertWriteLog(bucket: FolderBucket, doc: WriteLogDocument) {
  const written = await putJson(bucket, writeLogKey(doc.id), doc, "*");
  if (!written && !(await readJson<WriteLogDocument>(bucket, writeLogKey(doc.id)))) {
    throw new Error("System write journal was not persisted");
  }
}

export async function updateWriteLog(
  bucket: FolderBucket,
  id: string,
  patch: Partial<Pick<WriteLogDocument, "stage" | "payload">> & { updatedAt?: number },
) {
  await mutateJson<WriteLogDocument>(bucket, writeLogKey(id), current => {
    if (!current) return "skip";
    return {
      create: false,
      value: { ...current.value, ...patch, updatedAt: patch.updatedAt ?? Date.now() },
    };
  });
}

export async function listRecoverableWrites(bucket: FolderBucket, cutoff: number, limit: number) {
  const objects = await listAll(bucket, ".folder/write-log/");
  const docs: WriteLogDocument[] = [];
  for (const object of objects) {
    if (!object.key?.endsWith(".json")) continue;
    const doc = await readJson<WriteLogDocument>(bucket, object.key);
    if (!doc) continue;
    if ((doc.value.stage === "object_written" || doc.value.stage === "verified") && doc.value.updatedAt <= cutoff) {
      docs.push(doc.value);
    }
  }
  return docs.sort((a, b) => a.updatedAt - b.updatedAt).slice(0, limit);
}

export async function readDeadLetter(bucket: FolderBucket, id: string) {
  return (await readJson<DeadLetterDocument>(bucket, deadLetterKey(id)))?.value ?? null;
}

export async function saveDeadLetterDoc(bucket: FolderBucket, doc: DeadLetterDocument) {
  await putJson(bucket, deadLetterKey(doc.id), doc, "*");
}

export async function mutateDeadLetter(
  bucket: FolderBucket,
  id: string,
  mutate: (doc: DeadLetterDocument) => DeadLetterDocument | "skip" | "conflict",
) {
  return mutateJson<DeadLetterDocument>(bucket, deadLetterKey(id), current => {
    if (!current) return "skip";
    const next = mutate(current.value);
    if (next === "skip" || next === "conflict") return next;
    return { create: false, value: next };
  });
}

export async function listDeadLetterDocs(bucket: FolderBucket) {
  const objects = await listAll(bucket, ".folder/sync/dead-letters/");
  const docs: DeadLetterDocument[] = [];
  for (const object of objects) {
    if (!object.key?.endsWith(".json")) continue;
    const doc = await readJson<DeadLetterDocument>(bucket, object.key);
    if (doc) docs.push(doc.value);
  }
  return docs;
}

async function runsForJob(bucket: FolderBucket, jobId: string) {
  const objects = await listAll(bucket, ".folder/sync/runs/");
  const runs: RunDocument[] = [];
  for (const object of objects) {
    if (!object.key || !RUN_FILE.test(object.key)) continue;
    const doc = await readJson<RunDocument>(bucket, object.key);
    if (doc && doc.value.jobId === jobId) runs.push(doc.value);
  }
  return runs.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
}

/** Line-by-line equivalent of the former sync_dead_letters eligibility SQL. */
export async function isReplayEligible(bucket: FolderBucket, runId: string | null) {
  if (!runId) return false;
  const run = await readJson<RunDocument>(bucket, runKey(runId));
  if (!run) return false;
  const doc = run.value;
  if (doc.trigger === "immediate") return false;
  if (doc.status !== "queued" && doc.status !== "running") return false;
  if (doc.stopRequested) return false;
  const job = await readJson<SyncJob>(bucket, jobKey(doc.jobId));
  if (!job?.value.enabled || job.value.pausedReason) return false;
  if (doc.jobConfiguration !== jobConfiguration(job.value)) return false;
  const latest = (await runsForJob(bucket, doc.jobId))[0];
  return latest?.id === doc.id;
}

export async function journalHealth(bucket: FolderBucket) {
  const events = await listStoredEvents(bucket);
  const failed = events.filter(event => event.status === "failed").length;
  const backlog = events.filter(event => event.status === "pending" || event.status === "failed").length;
  let unresolved = 0;
  for (const object of await listAll(bucket, ".folder/write-log/")) {
    if (!object.key?.endsWith(".json")) continue;
    const doc = await readJson<WriteLogDocument>(bucket, object.key);
    if (doc && doc.value.stage !== "completed") unresolved += 1;
  }
  const outbox = (await listAll(bucket, ".folder/outbox/")).filter(object => object.key?.endsWith(".json")).length;
  const deadLetters = (await listDeadLetterDocs(bucket))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 25)
    .map(doc => ({
      id: doc.id,
      runId: doc.runId,
      type: doc.message?.type,
      attempts: doc.attempts,
      queue: doc.queue,
      createdAt: doc.createdAt,
      replayRequestedAt: doc.replayRequestedAt,
      replayedAt: doc.replayedAt,
    }));
  return {
    events: { backlog, failed },
    writes: { unresolved },
    fileOutbox: { backlog: outbox },
    deadLetters,
  };
}
