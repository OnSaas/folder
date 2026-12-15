import { getSchedulerState, SYNC_TICK_MIN_SECONDS } from "../../sync/engine";
import { getSyncQueue } from "../../sync/queue";
import { getD1Binding, getSyncStore } from "../../sync/runtime";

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
  const db = getD1Binding();
  const events = await db?.prepare(`SELECT COUNT(*) AS backlog,
    COALESCE(SUM(status = 'failed'), 0) AS failed
    FROM file_events WHERE status IN ('pending', 'failed')`).first<{ backlog: number; failed: number }>();
  const writes = await db?.prepare(`SELECT COUNT(*) AS unresolved
    FROM system_write_log WHERE stage != 'completed'`).first<{ unresolved: number }>();
  const deadLetters = await db?.prepare(`SELECT id, run_id AS runId, created_at AS createdAt,
    replay_requested_at AS replayRequestedAt, replayed_at AS replayedAt
    FROM sync_dead_letters ORDER BY created_at DESC LIMIT 25`).all();
  const fileOutbox = await db?.prepare("SELECT COUNT(*) AS backlog FROM file_event_outbox").first();
  return {
    databaseConfigured: Boolean(store), queueConfigured, enabled, ...scheduler, expiredRuns, events, writes, fileOutbox, deadLetters: deadLetters?.results,
    warning: !store || !queueConfigured || overdue || expiredRuns.length > 0 ? "调度异常" : undefined,
  };
});
