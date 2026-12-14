import { listSyncJobs, listSyncRuns } from "~~/server/sync/service";
import { getSyncStore } from "~~/server/sync/runtime";
import type { SyncRun } from "~~/server/storage/types";

export default defineEventHandler(async () => {
  const jobs = await listSyncJobs();
  const store = getSyncStore();
  const latest = new Map<string, SyncRun>();
  if (store) {
    for (const run of await store.listRecentRuns(100, true)) {
      if ((latest.get(run.jobId)?.startedAt ?? -1) < run.startedAt) latest.set(run.jobId, run);
    }
  } else {
    await Promise.all(jobs.map(async job => {
      const [run] = await listSyncRuns(job.id);
      if (run) latest.set(job.id, run);
    }));
  }
  return jobs.map(job => ({ ...job, runStatus: latest.get(job.id)?.status }));
});
