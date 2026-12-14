import { storageRepository } from "~~/server/repositories/storage";
import { syncJobRepository } from "~~/server/repositories/sync";

export default defineEventHandler(async (event) => {
  const { id } = getRouterParams(event);
  const jobs = await syncJobRepository.list();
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
