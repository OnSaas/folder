import { syncJobRepository, syncRunRepository } from "~~/server/repositories/sync";
import { ensureOwnerAndBucket } from "~~/server/utils/owner";
import { toDisplayPath } from "~~/server/utils/namespace";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const job = await syncJobRepository.get(id);
  if (!job) throw createError({ status: 404, message: "Job not found" });
  const { bucket } = await ensureOwnerAndBucket();
  const runs = await syncRunRepository.list(id);
  return runs.map((run) => ({
    ...run,
    errors: run.errors.map((err) => ({
      ...err,
      path: toDisplayPath(bucket.name, err.path),
    })),
  }));
});
