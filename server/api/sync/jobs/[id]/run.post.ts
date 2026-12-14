import { getSyncJob } from "~~/server/sync/service";
import { runSyncJob } from "~~/server/utils/sync";
import { ensureTickChain } from "~~/server/sync/engine";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const job = await getSyncJob(id);
  if (!job) throw createError({ status: 404, message: "Job not found" });
  const result = await runSyncJob(job, "manual");
  try {
    await ensureTickChain();
  } catch {
    // The manual run still succeeded; the tick chain can be restarted later.
  }
  return result;
});
