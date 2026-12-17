import { requireSyncStore } from "~~/server/sync/runtime";
import type { SyncRunSummary } from "~~/server/sync/store";
import type { SyncRun } from "~~/server/storage/types";

export default defineEventHandler(async () => {
  const store = requireSyncStore();
  const [jobs, runs] = await Promise.all([store.listJobs(), store.listRecentRunSummaries(100, true)]);
  const latest = new Map<string, SyncRunSummary>();
  for (const run of runs) {
    if ((latest.get(run.jobId)?.startedAt ?? -1) < run.startedAt) latest.set(run.jobId, run);
  }
  const activeRuns = new Map<string, SyncRun>();
  await Promise.all([...latest.values()]
    .filter(run => run.status === "running" || run.status === "queued")
    .map(async run => {
      const full = await store.getRun(run.id);
      if (full) activeRuns.set(full.jobId, full);
    }));
  return jobs.map(job => {
    const summary = latest.get(job.id);
    const run = activeRuns.get(job.id);
    return {
      ...job,
      runStatus: run?.status ?? summary?.status,
      runPhase: run?.phase,
      runStats: run?.stats,
    };
  });
});
