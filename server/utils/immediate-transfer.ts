import { notifyRun } from "../notifications/notify";
import { nudgeAutoclean } from "../autoclean/nudge";
import { ulid } from "ulidx";
import { getSyncStore } from "../sync/runtime";
import type { SyncStore } from "../sync/store";
import { SCHEMA_VERSION, type SyncRun, type TransferItem } from "../storage/types";
import type { TransferMode, TransferResult } from "./transfer";

export type ImmediateJournal = Pick<
  SyncStore,
  "saveRun" | "incrementRunStats" | "beginImmediateCompletion"
> & {
  saveItem(item: TransferItem): Promise<void>;
};

export function immediateJournal(store = getSyncStore()): ImmediateJournal {
  if (!store) {
    const err = new Error("同步存储未配置，同步引擎不可用") as Error & { statusCode?: number; status?: number };
    err.statusCode = 503;
    err.status = 503;
    throw err;
  }
  return {
    async saveRun(run) {
      const saved = await store.saveRun(run);
      if (run.status === "running" && run.stats.copied === 0) {
        await store.setCurrentPath(run.id, run.currentPath ?? null);
      }
      return saved;
    },
    incrementRunStats: (id, delta) => store.incrementRunStats(id, delta),
    async saveItem(item) {
      if (item.status === "pending" && !item.size) await store.upsertItems([item]);
      else await store.updateItem(item);
    },
    beginImmediateCompletion: id => store.beginImmediateCompletion(id),
  };
}

export async function executeImmediateTransfer(
  journal: ImmediateJournal,
  input: { mode: TransferMode; sourcePath: string; targetPath: string; scanned?: number },
  copy: (runId: string, copied: (bytes: number, count?: number) => Promise<void>) => Promise<{
    result: TransferResult;
    removeSource?: () => Promise<void>;
  }>,
  event?: Parameters<typeof notifyRun>[2],
) {
  const id = ulid();
  const startedAt = Date.now();
  const run: SyncRun = {
    schemaVersion: SCHEMA_VERSION, id, jobId: id, trigger: "immediate", mode: input.mode,
    status: "running", phase: "transfer", currentPath: input.sourcePath, startedAt,
    stats: { scanned: input.scanned ?? 1, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 },
    errors: [],
  };
  const item: TransferItem = {
    id, runId: id, jobId: id, sourcePath: input.sourcePath, targetPath: input.targetPath,
    op: "put", status: "pending", size: 0, sourceVersion: "", attempts: 1,
    createdAt: startedAt, updatedAt: startedAt,
  };
  let result: TransferResult;
  const addStats = async (delta: SyncStatsDelta) => {
    const stats = await journal.incrementRunStats(id, delta);
    if (stats) {
      run.stats = stats;
      return;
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
  };
  try {
    await journal.saveRun(run);
    await journal.saveItem(item);
    const prepared = await copy(id, async (bytes, count = 1) => {
      item.size = bytes;
      await addStats({ bytes: bytes - run.stats.bytes, copied: count - run.stats.copied });
      await journal.saveRun(run);
      await journal.saveItem(item);
    });
    result = prepared.result;
    if (await journal.beginImmediateCompletion(id)) {
      if (prepared.removeSource) {
        await prepared.removeSource();
        await addStats({ deleted: 1 });
      }
      run.status = result.warning ? "partial" : "success";
      if (result.warning) run.errors.push({ path: input.sourcePath, message: result.warning });
      item.status = "done";
    } else {
      run.status = "cancelled";
      item.status = run.stats.copied ? "done" : "skipped";
    }
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    run.status = "failed";
    await addStats({ failed: 1 }).catch(() => { run.stats.failed += 1; });
    run.errors.push({ path: input.sourcePath, message });
    item.status = "failed";
    item.error = message;
    await finish().catch(error => console.error("Could not record failed transfer", id, error));
    throw error;
  }

  // A journal outage after deleting the source must not report a failed move to the caller.
  await finish().catch(error => console.error("Could not finalize transfer", id, error));
  if (run.status === "success") await nudgeAutoclean();
  return {
    ...result,
    mode: input.mode,
    sourceDeleted: run.stats.deleted === 1,
    transferId: id,
    cancelled: run.status === "cancelled",
  };

  async function finish() {
    run.phase = "done";
    run.finishedAt = Date.now();
    const results = await Promise.allSettled([
      journal.saveRun(run),
      journal.saveItem({ ...item, updatedAt: run.finishedAt }),
    ]);
    if (results[0].status === "fulfilled") {
      await notifyRun(run, input.sourcePath.split("/").filter(Boolean).at(-1) || id, event);
    }
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }
}
