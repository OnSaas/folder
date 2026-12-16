import { nudgeAutoclean } from "~~/server/autoclean/nudge";
import { listSyncJobs, listSyncRuns } from "~~/server/sync/service";
import { getSyncStore } from "~~/server/sync/runtime";
import { listLegacyImmediateRuns } from "~~/server/utils/immediate-transfer";

export default defineEventHandler(async (event) => {
  const jobs = await listSyncJobs();
  const names = new Map(jobs.map(job => [job.id, job.name]));
  const store = getSyncStore();
  const runs = store
    ? await store.listRecentRuns(100)
    : (await Promise.all([...jobs.map(job => listSyncRuns(job.id)), listLegacyImmediateRuns()])).flat()
        .sort((a, b) => b.startedAt - a.startedAt).slice(0, 100);
  const listing = runs.map(run => ({
    ...run,
    name: names.get(run.jobId) || "",
    canStop: Boolean(store) && (run.status === "running" || run.status === "queued") &&
      (run.trigger !== "immediate" || run.phase === "transfer"),
  }));
  await nudgeAutoclean(event);
  return listing;
});
