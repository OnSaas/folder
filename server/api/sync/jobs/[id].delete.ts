import { withIdleSyncJob, deleteSyncJob } from "~~/server/sync/service";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  return withIdleSyncJob(id, async () => {
    await deleteSyncJob(id);
    return { ok: true };
  });
});
