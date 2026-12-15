import { AsyncLocalStorage } from "node:async_hooks";
import type { FileRecord } from "../storage/types";
import { getD1Binding } from "../sync/runtime";
import { getJson, getList } from "../storage/kv";
import { keys } from "../storage/keys";
import { recordFileEvent } from "./file-events";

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
  const db = getD1Binding();
  if (db) await db.prepare(`INSERT INTO file_event_outbox (id, payload, retry_at) VALUES (?, ?, ?)`)
    .bind(event.version, JSON.stringify(entry), Date.now() + 60_000).run();
  return async () => {
    if (!db) {
      await recordFileEvent(event);
      return;
    }
    try {
      await db.prepare("UPDATE file_event_outbox SET committed = 1 WHERE id = ?").bind(event.version).run();
      await recordFileEvent(event);
      await db.prepare("DELETE FROM file_event_outbox WHERE id = ?").bind(event.version).run();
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
  const db = getD1Binding();
  if (!db) return;
  const rows = await db.prepare("SELECT id, payload, committed FROM file_event_outbox WHERE retry_at <= ? ORDER BY retry_at LIMIT 50")
    .bind(Date.now()).all<{ id: string; payload: string; committed: number }>();
  for (const row of rows.results ?? []) {
    const entry = JSON.parse(row.payload) as Entry;
    try {
      if (row.committed || await mutationVisible(entry)) {
        await recordFileEvent(entry.event);
        await db.prepare("DELETE FROM file_event_outbox WHERE id = ?").bind(row.id).run();
        continue;
      }
    } catch (error) {
      console.warn("File event outbox recovery delayed", row.id, error instanceof Error ? error.name : "error");
    }
    await db.prepare("UPDATE file_event_outbox SET retry_at = ? WHERE id = ?")
      .bind(Date.now() + 300_000, row.id).run();
  }
}
