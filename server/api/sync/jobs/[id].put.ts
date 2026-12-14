import { getSyncJob, listSyncJobs, saveSyncJob } from "~~/server/sync/service";
import { parseJobBody, assertSourceStorage, assertTargetStorage } from "~~/server/utils/sync";
import { assertNoJobConflicts, validateJob } from "~~/server/sync/engine";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const existing = await getSyncJob(id);
  if (!existing) throw createError({ status: 404, message: "Job not found" });
  const body = await readBody(event);
  const parsed = parseJobBody(body, existing);
  await assertSourceStorage(parsed.sourceStorageId || "primary");
  await assertTargetStorage(parsed.targetStorageId);
  const next = {
    ...existing,
    ...parsed,
    id: existing.id,
    createdAt: existing.createdAt,
  };
  validateJob(next);
  assertNoJobConflicts(next, (await listSyncJobs()).filter((job) => job.id !== id));
  return saveSyncJob(next);
});
