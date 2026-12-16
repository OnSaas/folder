import { withIdleSyncJob, listSyncJobs, saveSyncJob } from "~~/server/sync/service";
import { parseJobBody, assertSourceStorage, assertTargetStorage } from "~~/server/utils/sync";
import { assertNoJobConflicts, syncStorageRoutes, validateStoredJob } from "~~/server/sync/engine";
import { nextRunAt } from "~~/server/utils/sync-match";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const body = await readBody(event);
  return withIdleSyncJob(id, async (existing) => {
    if (typeof body?.enabled === "boolean" && Object.keys(body).length === 1 && !body.enabled) {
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
});
