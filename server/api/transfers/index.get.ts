import { nudgeAutocleanFromPoll } from "~~/server/autoclean/nudge";
import { getSyncStore } from "~~/server/sync/runtime";

export default defineEventHandler(async (event) => {
  const store = getSyncStore();
  const [jobs, runs] = store ? await Promise.all([store.listJobs(), store.listRecentRuns(100)]) : [[], []];
  const names = new Map(jobs.map(job => [job.id, job.name]));
  const listing = runs.map(run => ({
    ...run,
    name: names.get(run.jobId) || "",
    canStop: Boolean(store) && (run.status === "running" || run.status === "queued") &&
      (run.trigger !== "immediate" || run.phase === "transfer"),
  }));
  await nudgeAutocleanFromPoll(event);
  return listing;
});
