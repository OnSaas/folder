import {
  type LogKind,
  type LogOutcome,
  type LogRecord,
  type TrashCandidate,
} from "../../shared/utils/autoclean";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import { keys } from "../storage/keys";
import { getJson, setJson } from "../storage/kv";
import type { D1Database } from "../sync/d1";
import { getD1Binding } from "../sync/runtime";
import { purgeTrashed } from "../utils/db";
import type { AutocleanDirectory, AutocleanState, DeleteResult } from "./types";

const CLEANABLE_RUN_STATUSES = "('success', 'failed', 'error')";
const DEAD_LETTER_HAS_ACTIVE_RUN = `EXISTS (
  SELECT 1 FROM sync_runs WHERE id = sync_dead_letters.run_id AND status IN ('queued', 'running')
)`;

const STATE_SQL = `CREATE TABLE IF NOT EXISTS autoclean_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at INTEGER NOT NULL
)`;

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

function changesOf(result: { meta?: { changes?: number } } | undefined) {
  const changes = Number(result?.meta?.changes ?? 0);
  return Number.isFinite(changes) ? changes : 0;
}

async function select(db: D1Database, sql: string, ...params: unknown[]) {
  try {
    const statement = params.length ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const result = await statement.all<Record<string, unknown>>();
    return result.results ?? [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no such table/i.test(message)) return [];
    throw error;
  }
}

async function scope() {
  const userId = await getJson<string>(keys.owner());
  if (!userId) return null;
  const bucket = await bucketRepository.getByUser(userId);
  if (!bucket) return null;
  return { userId, bucketName: bucket.name };
}

const liveDirectory: AutocleanDirectory = {
  async readSettings() {
    try {
      return await getJson(keys.autoclean());
    } catch (error) {
      // A missing storage binding fails closed (cleanup stays off). Tests that
      // never install KV hit this on every successful sync.
      if (!(error instanceof ReferenceError)) {
        console.error("Automatic cleanup settings could not be read", error instanceof Error ? error.name : "error");
      }
      return null;
    }
  },

  async writeSettings(settings) {
    await setJson(keys.autoclean(), settings);
  },

  async readState() {
    const db = getD1Binding();
    let persisted: number | null = null;
    if (db) {
      try {
        const row = await db.prepare("SELECT last_run_at AS lastRunAt FROM autoclean_state WHERE id = 1")
          .first<{ lastRunAt: number }>();
        if (row && Number.isFinite(Number(row.lastRunAt))) persisted = Number(row.lastRunAt);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/no such table/i.test(message)) {
          console.error("Automatic cleanup clock could not be read", error instanceof Error ? error.name : "error");
        }
      }
    }
    const stamps = [persisted, memoryLastRunAt].filter((value): value is number => typeof value === "number");
    if (!stamps.length) return null;
    return { lastRunAt: Math.max(...stamps) };
  },

  async writeState(state: AutocleanState) {
    // Remember the clock even when the table write fails, and never touch KV.
    memoryLastRunAt = state.lastRunAt;
    const db = getD1Binding();
    if (!db) return;
    await db.exec(STATE_SQL);
    await db.prepare(`INSERT INTO autoclean_state (id, last_run_at) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET last_run_at = excluded.last_run_at`)
      .bind(state.lastRunAt)
      .run();
  },

  async listLogs(kind) {
    const db = getD1Binding();
    if (!db) return [];
    if (kind === "sync-runs") {
      const rows = await select(db, "SELECT id, status, COALESCE(finished_at, started_at, created_at) AS at FROM sync_runs");
      return rows.map((row) => ({
        id: String(row.id),
        at: Number(row.at) || 0,
        outcome: outcomeOf(String(row.status || ""), "success", ["failed", "error"]),
      }));
    }
    if (kind === "dead-letters") {
      // Queued and running runs can still use their dead letters for replay.
      const rows = await select(db, `SELECT id, created_at AS at FROM sync_dead_letters
        WHERE NOT ${DEAD_LETTER_HAS_ACTIVE_RUN}`);
      return rows.map((row) => ({ id: String(row.id), at: Number(row.at) || 0, outcome: "failed" as const }));
    }
    if (kind === "transfer-items") {
      const rows = await select(db, `SELECT id, updated_at AS at, status FROM transfer_items
        WHERE status IN ('done', 'skipped')
          AND NOT EXISTS (SELECT 1 FROM sync_runs WHERE sync_runs.id = transfer_items.run_id)`);
      return rows.map((row) => ({ id: String(row.id), at: Number(row.at) || 0, outcome: "success" as const }));
    }
    if (kind === "file-events") {
      const rows = await select(db, "SELECT id, created_at AS at, status FROM file_events");
      return rows.map((row) => ({
        id: String(row.id),
        at: Number(row.at) || 0,
        outcome: outcomeOf(String(row.status || ""), "processed", ["failed"]),
      }));
    }
    if (kind === "write-log") {
      const rows = await select(db, "SELECT id, updated_at AS at, stage FROM system_write_log");
      return rows.map((row) => ({
        id: String(row.id),
        at: Number(row.at) || 0,
        outcome: outcomeOf(String(row.stage || ""), "completed", ["conflict"]),
      }));
    }
    if (kind === "event-outbox") {
      // committed = 1 means the file change is durable and the event may still
      // be unpublished. Recovery deletes the row after publication. Treating
      // these rows as finished logs would drop that event, so none are cleanable.
      const rows = await select(db, "SELECT id, retry_at AS at FROM file_event_outbox");
      return rows.map((row) => ({
        id: String(row.id),
        at: Number(row.at) || 0,
        outcome: "active" as const,
      }));
    }
    return [];
  },

  async deleteLogs(kind: LogKind, ids: string[]) {
    const db = getD1Binding();
    const deleted: string[] = [];
    const failed: string[] = [];
    if (!db) return { deleted, failed: [...ids] };
    for (const id of ids) {
      try {
        const removed = await deleteOne(db, kind, id);
        if (removed) deleted.push(id);
        else failed.push(id);
      } catch (error) {
        failed.push(id);
        console.error("Automatic cleanup skipped one log row", kind, error instanceof Error ? error.name : "error");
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
        console.error("Automatic cleanup skipped one trash item", error instanceof Error ? error.name : "error");
      }
    }
    return { deleted, failed };
  },
};

async function deleteOne(db: D1Database, kind: LogKind, id: string) {
  if (kind === "sync-runs") {
    const items = await db.prepare(`DELETE FROM transfer_items
      WHERE run_id = ? AND status IN ('done', 'skipped')
        AND EXISTS (SELECT 1 FROM sync_runs WHERE id = ? AND status IN ${CLEANABLE_RUN_STATUSES})`)
      .bind(id, id).run();
    const run = await db.prepare(`DELETE FROM sync_runs WHERE id = ? AND status IN ${CLEANABLE_RUN_STATUSES}`).bind(id).run();
    return changesOf(items) + changesOf(run) > 0;
  }
  if (kind === "dead-letters") {
    const result = await db.prepare(`DELETE FROM sync_dead_letters WHERE id = ? AND NOT ${DEAD_LETTER_HAS_ACTIVE_RUN}`)
      .bind(id).run();
    return changesOf(result) > 0;
  }
  if (kind === "transfer-items") {
    const result = await db.prepare(`DELETE FROM transfer_items
      WHERE id = ? AND status IN ('done', 'skipped')
        AND NOT EXISTS (SELECT 1 FROM sync_runs WHERE sync_runs.id = transfer_items.run_id)`)
      .bind(id).run();
    return changesOf(result) > 0;
  }
  if (kind === "file-events") {
    await db.prepare("DELETE FROM file_event_deliveries WHERE event_id = ? AND EXISTS (SELECT 1 FROM file_events WHERE id = ? AND status = 'processed')")
      .bind(id, id).run();
    const result = await db.prepare("DELETE FROM file_events WHERE id = ? AND status = 'processed'").bind(id).run();
    return changesOf(result) > 0;
  }
  if (kind === "write-log") {
    const result = await db.prepare("DELETE FROM system_write_log WHERE id = ? AND stage = 'completed'").bind(id).run();
    return changesOf(result) > 0;
  }
  // The outbox is a recovery queue, not a finished log. Never delete it here.
  return false;
}

export function resetAutocleanMemory() {
  memoryLastRunAt = null;
}
