import type { SyncJob, SyncRun } from "../storage/types";
import { syncJobRepository, syncRunRepository } from "../repositories/sync";
import { getSyncStore } from "./runtime";
import { importLegacyJobs, SYNC_LEASE_MS } from "./engine";

export async function listSyncJobs(): Promise<SyncJob[]> {
  const store = getSyncStore();
  if (!store) return syncJobRepository.list();
  await importLegacyJobs(store);
  return store.listJobs();
}

export async function getSyncJob(id: string): Promise<SyncJob | null> {
  const store = getSyncStore();
  if (!store) return syncJobRepository.get(id);
  await importLegacyJobs(store);
  return store.getJob(id);
}

export async function saveSyncJob(job: SyncJob): Promise<SyncJob> {
  const store = getSyncStore();
  if (!store) return syncJobRepository.save(job);
  return store.saveJob(job);
}

export async function deleteSyncJob(id: string): Promise<void> {
  const store = getSyncStore();
  if (!store) return syncJobRepository.delete(id);
  await store.deleteJob(id);
}

export async function listSyncRuns(jobId: string): Promise<SyncRun[]> {
  const store = getSyncStore();
  if (!store) return syncRunRepository.list(jobId);
  return store.listRuns(jobId);
}

export async function getSyncRun(id: string): Promise<SyncRun | null> {
  const store = getSyncStore();
  if (!store) {
    const runs = await syncRunRepository.get(id);
    return runs;
  }
  return store.getRun(id);
}

export async function withIdleSyncJob<T>(id: string, update: (job: SyncJob) => Promise<T>): Promise<T> {
  const store = getSyncStore();
  if (store) await importLegacyJobs(store);
  const now = Date.now();
  if (await store?.getActiveRun(id)) throw createError({ status: 409, message: "Wait for the current run to finish" });
  if (store && !await store.tryLockJob(id, now + SYNC_LEASE_MS, now)) {
    if (!await store.getJob(id)) throw createError({ status: 404, message: "Job not found" });
    throw createError({ status: 409, message: "Wait for the current run to finish" });
  }
  try {
    const job = await getSyncJob(id);
    if (!job) throw createError({ status: 404, message: "Job not found" });
    return await update(job);
  } finally {
    await store?.unlockJob(id);
  }
}
