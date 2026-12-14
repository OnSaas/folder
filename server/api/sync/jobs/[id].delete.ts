import { getSyncJob, deleteSyncJob } from "~~/server/sync/service";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const existing = await getSyncJob(id);
  if (!existing) throw createError({ status: 404, message: "Job not found" });
  await deleteSyncJob(id);
  return { ok: true };
});
