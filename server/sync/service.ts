import type { SyncJob, SyncRun } from "../storage/types";
import { getSyncStore } from "./runtime";
import { SYNC_LEASE_MS } from "./engine";

function storeOrThrow() {
  const store = getSyncStore();
  if (!store) {
    throw createError({ status: 503, message: "同步存储未配置，同步引擎不可用" });
  }
  return store;
}

export async function listSyncJobs(): Promise<SyncJob[]> {
  return storeOrThrow().listJobs();
}

export async function getSyncJob(id: string): Promise<SyncJob | null> {
  return storeOrThrow().getJob(id);
}

export async function saveSyncJob(job: SyncJob): Promise<SyncJob> {
  return storeOrThrow().saveJob(job);
}

export async function deleteSyncJob(id: string): Promise<void> {
  await storeOrThrow().deleteJob(id);
}

export async function listSyncRuns(jobId: string): Promise<SyncRun[]> {
  return storeOrThrow().listRuns(jobId);
}

export async function getSyncRun(id: string): Promise<SyncRun | null> {
  return storeOrThrow().getRun(id);
}

export async function withIdleSyncJob<T>(id: string, update: (job: SyncJob) => Promise<T>): Promise<T> {
  const store = storeOrThrow();
  const now = Date.now();
  if (await store.getActiveRun(id)) throw createError({ status: 409, message: "Wait for the current run to finish" });
  if (!await store.tryLockJob(id, now + SYNC_LEASE_MS, now)) {
    if (!await store.getJob(id)) throw createError({ status: 404, message: "Job not found" });
    throw createError({ status: 409, message: "Wait for the current run to finish" });
  }
  try {
    const job = await getSyncJob(id);
    if (!job) throw createError({ status: 404, message: "Job not found" });
    return await update(job);
  } finally {
    await store.unlockJob(id);
  }
}
