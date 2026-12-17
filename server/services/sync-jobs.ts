import { ulid } from "ulidx";
import { SCHEMA_VERSION } from "~~/server/storage/types";
import { withIdleSyncJob, listSyncJobs, saveSyncJob } from "~~/server/sync/service";
import { parseJobBody, assertSourceStorage, assertTargetStorage } from "~~/server/utils/sync";
import { assertNoJobConflicts, ensureTickChain, startSyncRun, syncStorageRoutes, validateStoredJob } from "~~/server/sync/engine";
import { nextRunAt } from "~~/server/utils/sync-match";

export async function createSyncJob(body: unknown) {
  const parsed = parseJobBody(body);
  await assertSourceStorage(parsed.sourceStorageId || "primary");
  await assertTargetStorage(parsed.targetStorageId);
  const now = Date.now();
  const job = {
    ...parsed,
    schemaVersion: SCHEMA_VERSION,
    id: ulid() as string,
    createdAt: now,
    updatedAt: now,
  };
  await validateStoredJob(job);
  assertNoJobConflicts(job, await listSyncJobs(), await syncStorageRoutes());
  return saveSyncJob(job);
}

export async function updateSyncJob(id: string, body: unknown) {
  return withIdleSyncJob(id, async (existing) => {
    if (body && typeof body === "object" && "enabled" in body && body.enabled === false && Object.keys(body).length === 1) {
      return saveSyncJob({ ...existing, enabled: false, updatedAt: Date.now() });
    }
    const parsed = parseJobBody(body, existing);
    await assertSourceStorage(parsed.sourceStorageId || "primary");
    await assertTargetStorage(parsed.targetStorageId);
    const now = Date.now();
    const scheduleChanged = JSON.stringify(parsed.schedule) !== JSON.stringify(existing.schedule);
    const next = {
      ...existing,
      ...parsed,
      updatedAt: now,
      nextRunAt: scheduleChanged ? nextRunAt(parsed.schedule, now) : parsed.nextRunAt,
    };
    await validateStoredJob(next);
    assertNoJobConflicts(next, await listSyncJobs(), await syncStorageRoutes());
    return saveSyncJob(next);
  });
}

export async function runManualSync(id: string, body?: { retry?: boolean }) {
  const result = await startSyncRun(id, "manual", { retry: body?.retry === true });
  try {
    await ensureTickChain();
  } catch {
    // The manual run still succeeded; the tick chain can be restarted later.
  }
  return result;
}
