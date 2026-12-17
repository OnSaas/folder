import { requireSyncStore } from "~~/server/sync/runtime";
import type { SyncRunSummary } from "~~/server/sync/store";

export default defineEventHandler(async () => {
  const store = requireSyncStore();
  const [jobs, runs] = await Promise.all([store.listJobs(), store.listRecentRunSummaries(100, true)]);
  const latest = new Map<string, SyncRunSummary>();
  for (const run of runs) {
    if ((latest.get(run.jobId)?.startedAt ?? -1) < run.startedAt) latest.set(run.jobId, run);
  }
  return jobs.map(job => ({ ...job, runStatus: latest.get(job.id)?.status }));
});
