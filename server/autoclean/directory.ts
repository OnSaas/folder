import {
  type LogKind,
  type LogOutcome,
  type TrashCandidate,
} from "../../shared/utils/autoclean";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import { keys } from "../storage/keys";
import { getJson, setJson } from "../storage/kv";
import { deletePrefix, listAll, mutateJson, readJson, type FolderBucket } from "../sync/r2-bucket";
import {
  type AutocleanStateDocument,
  type DeadLetterDocument,
  type IdemPointer,
  type OutboxDocument,
  type RunDocument,
  type StoredFileEvent,
  type WriteLogDocument,
  autocleanStateKey,
  deadLetterKey,
  eventIdemKey,
  eventKey,
  runKey,
  safeObjectId,
  statsPrefix,
  writeLogKey,
} from "../sync/r2-layout";
import type { TransferItem } from "../storage/types";
import { getBlobBinding } from "../sync/runtime";
import { purgeTrashed } from "../utils/db";
import type { AutocleanDirectory, AutocleanState } from "./types";

const CLEANABLE_RUN = new Set(["success", "failed", "error"]);
const ACTIVE_RUN = new Set(["queued", "running"]);
const RUN_FILE = /^\.folder\/sync\/runs\/[^/]+\.json$/;
const EVENT_FILE = /^\.folder\/events\/[^/]+\.json$/;
const ITEM_FILE = /^\.folder\/sync\/items\/[^/]+\/[^/]+\.json$/;
const DEAD_FILE = /^\.folder\/sync\/dead-letters\/[^/]+\.json$/;
const WRITE_FILE = /^\.folder\/write-log\/[^/]+\.json$/;
const OUTBOX_FILE = /^\.folder\/outbox\/[^/]+\.json$/;
const ARCHIVE_EVENT = /^\.folder\/archive\/\d{4}-\d{2}\/events\/[^/]+\.json$/;
const ARCHIVE_ITEM = /^\.folder\/archive\/\d{4}-\d{2}\/sync\/items\/[^/]+\/[^/]+\.json$/;
const ARCHIVE_DEAD = /^\.folder\/archive\/\d{4}-\d{2}\/sync\/dead-letters\/[^/]+\.json$/;
const ARCHIVE_RUN = /^\.folder\/archive\/\d{4}-\d{2}\/sync\/runs\/[^/]+\.json$/;

let memoryLastRunAt: number | null = null;
let override: AutocleanDirectory | null = null;

export function setAutocleanDirectory(next: AutocleanDirectory | null) {
  override = next;
}

export function currentDirectory(): AutocleanDirectory {
  return override ?? liveDirectory;
}

function outcomeOf(status: string, success: string, failed: string[]): LogOutcome {
  if (status === success) return "success";
  if (failed.includes(status)) return "failed";
  return "active";
}

function named(error: unknown) {
  return error instanceof Error ? error.name : "error";
}

async function scope() {
  const userId = await getJson<string>(keys.owner());
  if (!userId) return null;
  const bucket = await bucketRepository.getByUser(userId);
  if (!bucket) return null;
  return { userId, bucketName: bucket.name };
}

async function readDoc<T>(bucket: FolderBucket, key: string): Promise<T | null> {
  try {
    return (await readJson<T>(bucket, key))?.value ?? null;
  } catch (error) {
    console.error("Automatic cleanup skipped one unreadable record", named(error));
    return null;
  }
}

async function keysMatching(bucket: FolderBucket, prefix: string, pattern: RegExp) {
  const keys: string[] = [];
  for (const object of await listAll(bucket, prefix)) {
    if (object.key && pattern.test(object.key)) keys.push(object.key);
  }
  return keys;
}

async function archivedRest(bucket: FolderBucket, rest: string) {
  const suffix = `/${rest}`;
  const found: string[] = [];
  for (const key of await keysMatching(bucket, ".folder/archive/", /^\.folder\/archive\/\d{4}-\d{2}\//)) {
    if (key.endsWith(suffix)) found.push(key);
  }
  return found;
}

async function removeKey(bucket: FolderBucket, key: string) {
  if (await bucket.head(key)) await bucket.delete(key);
}

type Located<T> = { key: string; value: T };

async function collect<T extends { id: string }>(bucket: FolderBucket, keys: string[]): Promise<Located<T>[]> {
  const byId = new Map<string, Located<T>>();
  for (const key of keys) {
    const value = await readDoc<T>(bucket, key);
    if (!value?.id || byId.has(value.id)) continue;
    byId.set(value.id, { key, value });
  }
  return [...byId.values()];
}

async function runRecords(bucket: FolderBucket) {
  const keys = [
    ...await keysMatching(bucket, ".folder/sync/runs/", RUN_FILE),
    ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_RUN),
  ];
  return collect<RunDocument & { status: string }>(bucket, keys);
}

const liveDirectory: AutocleanDirectory = {
  async readSettings() {
    try {
      return await getJson(keys.autoclean());
    } catch (error) {
      // A missing storage binding fails closed (cleanup stays off). Tests that
      // never install KV hit this on every successful sync.
      if (!(error instanceof ReferenceError)) {
        console.error("Automatic cleanup settings could not be read", named(error));
      }
      return null;
    }
  },

  async writeSettings(settings) {
    await setJson(keys.autoclean(), settings);
  },

  async readState() {
    const bucket = getBlobBinding();
    let persisted: number | null = null;
    if (bucket) {
      try {
        const row = await readJson<AutocleanStateDocument>(bucket, autocleanStateKey());
        if (row && Number.isFinite(Number(row.value.lastRunAt))) persisted = Number(row.value.lastRunAt);
      } catch (error) {
        console.error("Automatic cleanup clock could not be read", named(error));
      }
    }
    const stamps = [persisted, memoryLastRunAt].filter((value): value is number => typeof value === "number");
    if (!stamps.length) return null;
    return { lastRunAt: Math.max(...stamps) };
  },

  async writeState(state: AutocleanState) {
    // Remember the clock even when the object write fails, and never touch KV.
    memoryLastRunAt = state.lastRunAt;
    const bucket = getBlobBinding();
    if (!bucket) return;
    await mutateJson<AutocleanStateDocument>(bucket, autocleanStateKey(), current => ({
      create: !current,
      value: { lastRunAt: state.lastRunAt },
    }));
  },

  async listLogs(kind) {
    const bucket = getBlobBinding();
    if (!bucket) return [];
    if (kind === "sync-runs") {
      return (await runRecords(bucket)).map((row) => ({
        id: row.value.id,
        at: Number(row.value.finishedAt ?? row.value.startedAt) || 0,
        outcome: outcomeOf(String(row.value.status || ""), "success", ["failed", "error"]),
      }));
    }
    if (kind === "dead-letters") {
      const runs = new Map((await runRecords(bucket)).map((row) => [row.value.id, String(row.value.status || "")]));
      const keys = [
        ...await keysMatching(bucket, ".folder/sync/dead-letters/", DEAD_FILE),
        ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_DEAD),
      ];
      const letters = await collect<DeadLetterDocument>(bucket, keys);
      return letters
        .filter((row) => !ACTIVE_RUN.has(runs.get(row.value.runId || "") || ""))
        .map((row) => ({ id: row.value.id, at: Number(row.value.createdAt) || 0, outcome: "failed" as const }));
    }
    if (kind === "transfer-items") {
      const runs = new Set((await runRecords(bucket)).map((row) => row.value.id));
      const keys = [
        ...await keysMatching(bucket, ".folder/sync/items/", ITEM_FILE),
        ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_ITEM),
      ];
      const items = await collect<TransferItem>(bucket, keys);
      return items
        .filter((row) => (row.value.status === "done" || row.value.status === "skipped") && !runs.has(row.value.runId))
        .map((row) => ({ id: row.value.id, at: Number(row.value.updatedAt) || 0, outcome: "success" as const }));
    }
    if (kind === "file-events") {
      const keys = [
        ...await keysMatching(bucket, ".folder/events/", EVENT_FILE),
        ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_EVENT),
      ];
      const events = await collect<StoredFileEvent>(bucket, keys);
      return events.map((row) => ({
        id: row.value.id,
        at: Number(row.value.createdAt) || 0,
        outcome: outcomeOf(String(row.value.status || ""), "processed", ["failed"]),
      }));
    }
    if (kind === "write-log") {
      const rows = await collect<WriteLogDocument>(bucket, await keysMatching(bucket, ".folder/write-log/", WRITE_FILE));
      return rows.map((row) => ({
        id: row.value.id,
        at: Number(row.value.updatedAt) || 0,
        outcome: outcomeOf(String(row.value.stage || ""), "completed", ["conflict"]),
      }));
    }
    if (kind === "event-outbox") {
      // committed rows can still be unpublished. Recovery deletes them after
      // publication. None of these records are cleanable.
      const rows = await collect<OutboxDocument>(bucket, await keysMatching(bucket, ".folder/outbox/", OUTBOX_FILE));
      return rows.map((row) => ({
        id: row.value.id,
        at: Number(row.value.retryAt) || 0,
        outcome: "active" as const,
      }));
    }
    return [];
  },

  async deleteLogs(kind: LogKind, ids: string[]) {
    const bucket = getBlobBinding();
    const deleted: string[] = [];
    const failed: string[] = [];
    if (!bucket) return { deleted, failed: [...ids] };
    for (const id of ids) {
      try {
        const removed = await deleteOne(bucket, kind, id);
        if (removed) deleted.push(id);
        else failed.push(id);
      } catch (error) {
        failed.push(id);
        console.error("Automatic cleanup skipped one log row", kind, named(error));
      }
    }
    return { deleted, failed };
  },

  async listTrash() {
    const current = await scope();
    if (!current) return [];
    const files = await fileRepository.listTrash(current.userId);
    const items: TrashCandidate[] = [];
    for (const file of files) {
      if (file.bucketName !== current.bucketName || !file.deletedAt) continue;
      items.push({
        id: file.id,
        name: file.name,
        path: file.path,
        parentId: file.parentId || "",
        type: file.type,
        size: file.size || 0,
        deletedAt: file.deletedAt,
      });
    }
    return items;
  },

  async purgeTrash(ids) {
    const current = await scope();
    const deleted: string[] = [];
    const failed: string[] = [];
    if (!current) return { deleted, failed: [...ids] };
    for (const id of ids) {
      try {
        const result = await purgeTrashed(current.bucketName, current.userId, [id]);
        if (result.deleted > 0) deleted.push(id);
        else failed.push(id);
      } catch (error) {
        failed.push(id);
        console.error("Automatic cleanup skipped one trash item", named(error));
      }
    }
    return { deleted, failed };
  },
};

async function deleteLiveAndArchive(bucket: FolderBucket, liveKey: string) {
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

async function deleteOne(bucket: FolderBucket, kind: LogKind, id: string) {
  if (kind === "sync-runs") {
    const runs = await runRecords(bucket);
    const run = runs.find((row) => row.value.id === id);
    if (!run || !CLEANABLE_RUN.has(String(run.value.status || ""))) return false;
    const itemKeys = [
      ...await keysMatching(bucket, `.folder/sync/items/${safeObjectId(id)}/`, /\.json$/),
      ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_ITEM),
    ];
    let removed = 0;
    for (const key of itemKeys) {
      if (!key.includes(`/sync/items/${safeObjectId(id)}/`)) continue;
      const item = await readDoc<TransferItem>(bucket, key);
      if (!item || (item.status !== "done" && item.status !== "skipped")) continue;
      await removeKey(bucket, key);
      removed += 1;
    }
    await deletePrefix(bucket, statsPrefix(id));
    removed += await deleteLiveAndArchive(bucket, runKey(id));
    return removed > 0;
  }
  if (kind === "dead-letters") {
    const live = deadLetterKey(id);
    const copies = [live, ...await archivedRest(bucket, live.slice(".folder/".length))];
    const letter = (await Promise.all(copies.map(key => readDoc<DeadLetterDocument>(bucket, key)))).find(Boolean);
    if (!letter) return false;
    if (letter.runId) {
      const run = (await runRecords(bucket)).find((row) => row.value.id === letter.runId);
      if (run && ACTIVE_RUN.has(String(run.value.status || ""))) return false;
    }
    return await deleteLiveAndArchive(bucket, live) > 0;
  }
  if (kind === "transfer-items") {
    const runs = new Set((await runRecords(bucket)).map((row) => row.value.id));
    const keys = [
      ...await keysMatching(bucket, ".folder/sync/items/", ITEM_FILE),
      ...await keysMatching(bucket, ".folder/archive/", ARCHIVE_ITEM),
    ];
    const matches = [];
    for (const key of keys) {
      const item = await readDoc<TransferItem>(bucket, key);
      if (item?.id === id) matches.push({ key, item });
    }
    const item = matches[0]?.item;
    if (!item || (item.status !== "done" && item.status !== "skipped") || runs.has(item.runId)) return false;
    for (const match of matches) await removeKey(bucket, match.key);
    return true;
  }
  if (kind === "file-events") {
    const live = eventKey(id);
    const copies = [live, ...await archivedRest(bucket, live.slice(".folder/".length))];
    const event = (await Promise.all(copies.map(key => readDoc<StoredFileEvent>(bucket, key)))).find(Boolean);
    if (!event || event.status !== "processed") return false;
    await deletePrefix(bucket, `.folder/events/${safeObjectId(id)}/deliveries/`);
    if (event.idempotencyKey) await removeKey(bucket, eventIdemKey(event.idempotencyKey));
    else {
      for (const object of await listAll(bucket, ".folder/events/idem/")) {
        if (!object.key) continue;
        const pointer = await readDoc<IdemPointer>(bucket, object.key);
        if (pointer?.eventId === id) await removeKey(bucket, object.key);
      }
    }
    return await deleteLiveAndArchive(bucket, live) > 0;
  }
  if (kind === "write-log") {
    const key = writeLogKey(id);
    const row = await readDoc<WriteLogDocument>(bucket, key);
    if (!row || row.stage !== "completed") return false;
    await removeKey(bucket, key);
    return true;
  }
  // The outbox is a recovery queue, not a finished log. Never delete it here.
  return false;
}

export function resetAutocleanMemory() {
  memoryLastRunAt = null;
}
