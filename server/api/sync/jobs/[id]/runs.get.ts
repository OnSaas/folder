import { nudgeAutocleanFromPoll } from "~~/server/autoclean/nudge";
import { getSyncJob, listSyncRuns } from "~~/server/sync/service";
import { ensureOwnerAndBucket } from "~~/server/utils/owner";
import { toDisplayPath } from "~~/server/utils/namespace";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const job = await getSyncJob(id);
  if (!job) throw createError({ status: 404, message: "Job not found" });
  const { bucket } = await ensureOwnerAndBucket();
  const runs = await listSyncRuns(id);
  const listing = runs.map((run) => ({
    ...run,
    errors: run.errors.map((err) => ({
      ...err,
      path: run.phase ? err.path : toDisplayPath(bucket.name, err.path),
    })),
  }));
  await nudgeAutocleanFromPoll(event);
  return listing;
});
