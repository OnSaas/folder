import { ulid } from "ulidx";
import { SCHEMA_VERSION } from "~~/server/storage/types";
import { listSyncJobs, saveSyncJob } from "~~/server/sync/service";
import { parseJobBody, assertSourceStorage, assertTargetStorage } from "~~/server/utils/sync";
import { assertNoJobConflicts, syncStorageRoutes, validateStoredJob } from "~~/server/sync/engine";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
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
});
