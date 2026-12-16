import { storageRepository } from "~~/server/repositories/storage";
import { listSyncJobs } from "~~/server/sync/service";

export default defineEventHandler(async (event) => {
  const { id } = getRouterParams(event);
  const jobs = await listSyncJobs();
  const referencing = jobs.filter((job) => job.targetStorageId === id);
  if (referencing.length) {
    throw createError({
      status: 409,
      message: `Storage is referenced by ${referencing.length} sync job(s): ${referencing.map((job) => job.id).join(", ")}. Remove or repoint them first.`,
    });
  }
  await storageRepository.delete(id);
  return { ok: true };
});
