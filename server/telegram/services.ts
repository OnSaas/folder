import { storageRepository } from "../repositories/storage";
import { runManualSync } from "../services/sync-jobs";
import { requireSyncStore } from "../sync/runtime";
import { getBucketSize, searchFiles } from "../utils/db";
import { findOwnerBucket } from "../utils/owner";
import { refreshStorageQuota } from "../utils/storage-quota";
import { toPublicStorage } from "../utils/storages";
import { consumeBindCode, readSettings } from "./state";

export function telegramServices(connection: string, chatId: string) {
  const tasks = async () => (await requireSyncStore().listJobs()).filter(job => !job.deletedAt);
  return {
    bind: consumeBindCode.bind(null, connection),
    tasks,
    async status() {
      const store = requireSyncStore();
      const jobs = await tasks();
      const runs = await store.listRecentRunSummaries(Number.MAX_SAFE_INTEGER, true);
      const latest = new Map<string, typeof runs[number]>();
      const active = new Map<string, string>();
      for (const run of runs) {
        if (run.status === "running" || run.status === "queued") {
          if (!active.has(run.jobId)) active.set(run.jobId, run.status);
        } else if (!latest.has(run.jobId)) {
          latest.set(run.jobId, run);
        }
      }
      return jobs.map(job => {
        const last = latest.get(job.id);
        return { ...job, last: last ? { status: last.status, time: last.startedAt } : undefined, active: active.get(job.id) };
      });
    },
    async run(id: string) {
      const current = await readSettings();
      if (current.connection !== connection || current.chat?.id !== chatId || !current.enabled) return "unavailable" as const;
      try {
        const result = await runManualSync(id);
        if (!result.skipped) return "started" as const;
        if (result.reason === "running" || result.reason === "locked") return "running" as const;
        return result.reason === "deleted" ? "missing" as const : "unavailable" as const;
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 404) return "missing" as const;
        throw error;
      }
    },
    async usage() {
      const [storages, owner] = await Promise.all([storageRepository.list(), findOwnerBucket()]);
      return Promise.all(storages.map(async storage => {
        if (storage.id === "primary") {
          return {
            name: "系统存储",
            used: owner ? await getBucketSize(owner.name) : 0,
            total: Number(useRuntimeConfig().public.storageLimitGb) * 1_000_000_000,
          };
        }
        const row = toPublicStorage(storage, await refreshStorageQuota(storage));
        return { name: row.name, used: row.quota?.used ?? row.usedBytes, total: row.quota?.total ?? row.totalBytes };
      }));
    },
    async search(keyword: string) {
      const owner = await findOwnerBucket();
      return owner ? searchFiles(owner.name, keyword, 10, owner.userId) : [];
    },
  };
}
