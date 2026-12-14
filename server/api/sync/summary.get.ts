import { listSyncJobs, listSyncRuns } from "~~/server/sync/service";

export default defineEventHandler(async () => {
  const jobs = await listSyncJobs();
  let failed = 0;
  let running = 0;
  let enabled = 0;
  let nextRunAt: number | undefined;
  for (const job of jobs) {
    if (job.enabled) enabled += 1;
    if (job.failedPaths.length) failed += 1;
    if (job.nextRunAt && (!nextRunAt || job.nextRunAt < nextRunAt)) nextRunAt = job.nextRunAt;
    const runs = await listSyncRuns(job.id);
    if (runs.some((run) => run.status === "running" || run.status === "queued")) running += 1;
  }
  return { total: jobs.length, enabled, failed, running, nextRunAt };
});
