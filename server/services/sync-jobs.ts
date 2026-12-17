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
  const saved = await saveSyncJob(job);
  await startSchedulerFor(saved);
  return saved;
}

export async function updateSyncJob(id: string, body: unknown) {
  const saved = await withIdleSyncJob(id, async (existing) => {
    if (body && typeof body === "object" && "enabled" in body && body.enabled === false && Object.keys(body).length === 1) {
      return saveSyncJob({ ...existing, enabled: false, updatedAt: Date.now() });
    }
    const parsed = parseJobBody(body, existing);
    await assertSourceStorage(parsed.sourceStorageId || "primary");
    await assertTargetStorage(parsed.targetStorageId);
    const now = Date.now();
    const scheduleChanged = JSON.stringify(parsed.schedule) !== JSON.stringify(existing.schedule);
    const refreshSchedule = scheduleChanged || (!existing.enabled && parsed.enabled) || parsed.nextRunAt === undefined;
    const next = {
      ...existing,
      ...parsed,
      updatedAt: now,
      nextRunAt: refreshSchedule ? nextRunAt(parsed.schedule, now) : parsed.nextRunAt,
    };
    await validateStoredJob(next);
    assertNoJobConflicts(next, await listSyncJobs(), await syncStorageRoutes());
    return saveSyncJob(next);
  });
  await startSchedulerFor(saved);
  return saved;
}

async function startSchedulerFor(job: Parameters<typeof saveSyncJob>[0]) {
  if (!job.enabled || (job.schedule.kind === "manual" && !job.eventTrigger)) return;
  try {
    await ensureTickChain();
  } catch (error) {
    console.warn("Could not start sync scheduler", error instanceof Error ? error.name : "error");
  }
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
