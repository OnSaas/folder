import { getSyncJob } from "~~/server/sync/service";
import { previewMirrorDeletes } from "~~/server/sync/engine";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const job = await getSyncJob(id);
  if (!job) throw createError({ status: 404, message: "Job not found" });
  return previewMirrorDeletes(id);
});
