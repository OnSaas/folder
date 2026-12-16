import { getSchedulerState, SYNC_TICK_MIN_SECONDS } from "../../sync/engine";
import { getSyncQueue } from "../../sync/queue";
import { journalHealth } from "../../sync/r2-journal";
import { getBlobBinding, getSyncStore } from "../../sync/runtime";

export default defineEventHandler(async () => {
  const store = getSyncStore();
  const queueConfigured = Boolean(getSyncQueue());
  const scheduler = await getSchedulerState();
  const enabled = await store?.countEnabledJobs() ?? 0;
  const now = Date.now();
  const overdue = enabled > 0 && scheduler.nextAt + SYNC_TICK_MIN_SECONDS * 1000 < now;
  const recent = await store?.listRecentRuns(100) ?? [];
  const expiredRuns = recent
    .filter(run => run.trigger !== "immediate" && ["queued", "running"].includes(run.status)
      && (run.leaseUntil ?? 0) <= now)
    .map(run => run.id);
  const blob = getBlobBinding();
  const journal = blob ? await journalHealth(blob) : {};
  return {
    databaseConfigured: Boolean(store),
    queueConfigured,
    enabled,
    ...scheduler,
    expiredRuns,
    ...journal,
    warning: !store || !queueConfigured || overdue || expiredRuns.length > 0 ? "调度异常" : undefined,
  };
});
