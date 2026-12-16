import { AsyncLocalStorage } from "node:async_hooks";
import type { FileRecord } from "../storage/types";
import { getBlobBinding } from "../sync/runtime";
import { getJson, getList } from "../storage/kv";
import { keys } from "../storage/keys";
import { recordFileEvent } from "./file-events";
import { delayOutbox, deleteOutbox, insertOutbox, listDueOutbox, markOutboxCommitted } from "../sync/r2-journal";

type EventInput = Parameters<typeof recordFileEvent>[0];
const context = new AsyncLocalStorage<{ source: string; copyFrom?: string; move?: boolean }>();

export function withFileEventOutbox<T>(source: string, operation: () => T, options?: { copyFrom?: string; move?: boolean }) {
  return context.run({ source, ...options }, operation);
}

type Entry = { event: EventInput; record: FileRecord; oldPath?: string };

export async function stageFileMutation(record: FileRecord, before?: FileRecord | null) {
  const operation = context.getStore();
  if (!operation) return;
  const pathChanged = Boolean(before && before.path !== record.path);
  const op = record.deletedAt
    ? before?.deletedAt ? undefined : "delete"
    : pathChanged
      ? !operation.move && before?.parentId === record.parentId ? "rename" : "move"
      : !before || before.deletedAt
        ? operation.copyFrom ? "copy" : record.type === "folder" ? "mkdir" : "put"
        : record.type !== "folder" && !operation.copyFrom ? "put" : undefined;
  if (!op) return;
  const event: EventInput = {
    op, source: operation.source, bucketName: record.bucketName, path: record.path,
    previousPath: pathChanged ? before?.path : op === "copy" ? operation.copyFrom : null,
    userId: record.userId, fileId: record.id, size: record.type === "folder" ? null : record.size,
    version: crypto.randomUUID(),
  };
  const entry: Entry = { event, record, oldPath: pathChanged ? before?.path : undefined };
  const bucket = getBlobBinding();
  if (bucket) await insertOutbox(bucket, String(event.version), JSON.stringify(entry), Date.now() + 60_000);
  return async () => {
    if (!bucket) {
      await recordFileEvent(event);
      return;
    }
    try {
      await markOutboxCommitted(bucket, String(event.version));
      await recordFileEvent(event);
      await deleteOutbox(bucket, String(event.version));
    } catch (error) {
      console.warn("File event publication delayed", event.version, error instanceof Error ? error.name : "error");
    }
  };
}

async function mutationVisible({ record, oldPath }: Entry) {
  const stored = await getJson<FileRecord>(keys.file(record.id));
  if (!stored || stored.path !== record.path || stored.updatedAt !== record.updatedAt ||
      stored.deletedAt !== record.deletedAt) return false;
  const [pathId, children] = await Promise.all([
    getJson<string>(keys.path(record.bucketName, record.path)),
    getList(keys.children(record.bucketName, record.parentId)),
  ]);
  if (oldPath && await getJson<string>(keys.path(record.bucketName, oldPath)) === record.id) return false;
  if (record.deletedAt) {
    return pathId !== record.id && !children.includes(record.id) &&
      (await getList(keys.trash(record.userId))).includes(record.id);
  }
  return pathId === record.id && children.includes(record.id);
}

export async function recoverFileEventOutbox() {
  const bucket = getBlobBinding();
  if (!bucket) return;
  const rows = await listDueOutbox(bucket, Date.now(), 50);
  for (const row of rows) {
    const entry = JSON.parse(row.payload) as Entry;
    try {
      if (row.committed || await mutationVisible(entry)) {
        await recordFileEvent(entry.event);
        await deleteOutbox(bucket, row.id);
        continue;
      }
    } catch (error) {
      console.warn("File event outbox recovery delayed", row.id, error instanceof Error ? error.name : "error");
    }
    await delayOutbox(bucket, row.id, Date.now() + 300_000);
  }
}
