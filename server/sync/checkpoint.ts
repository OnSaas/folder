import { notifyRun } from "../notifications/notify";
import type { SyncJob, SyncRun } from "../storage/types";
import type { SyncStore } from "./store";

export async function stopAtCheckpoint(store: SyncStore, run: SyncRun, job: SyncJob) {
  const operation = (await store.getRunState(run.id))?.stopRequested;
  if (!operation) return false;
  const now = Date.now();
  run.status = operation === "pause" ? "paused" : "cancelled";
  run.phase = "done";
  run.finishedAt = now;
  run.leaseUntil = 0;
  if (operation === "pause") {
    await store.saveJob({ ...job, pausedReason: "Paused by owner", updatedAt: now });
  }
  await store.setCurrentPath(run.id, null);
  await store.saveRun(run);
  await store.unlockJob(job.id, now, run.id);
  await notifyRun(run, job.name);
  return true;
}
