import { getStoredDriver } from "../storage/drivers";
import type { QuotaInfo } from "../storage/drivers/types";
import type { StorageRecord } from "../storage/types";

const CACHE_TTL_MS = 5 * 60 * 1000;

type StorageQuotaRecord = Pick<StorageRecord, "id" | "type" | "enabled" | "updatedAt">;
type CachedQuota = {
  quota: QuotaInfo | null;
  type: StorageRecord["type"];
  updatedAt: number;
  expiresAt: number;
};

function validBytes(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function publicStorageQuota(
  record: Pick<StorageRecord, "usedBytes" | "totalBytes">,
  liveQuota?: QuotaInfo | null
) {
  const used = liveQuota ? liveQuota.usedBytes : record.usedBytes;
  if (!validBytes(used)) return null;
  const totalBytes = liveQuota ? liveQuota.totalBytes : record.totalBytes;
  const total = validBytes(totalBytes) && totalBytes > 0 ? totalBytes : null;
  const remaining = liveQuota?.remainingBytes;
  return {
    used,
    total,
    remaining: validBytes(remaining) ? remaining : total == null ? null : Math.max(0, total - used),
  };
}

async function fetchStoredQuota(id: string) {
  const driver = await getStoredDriver(id, { requireEnabled: true });
  return driver.caps.quota && driver.quota ? driver.quota() : null;
}

export function createStorageQuotaRefresher({
  now = Date.now,
  fetchQuota = fetchStoredQuota,
  timeoutMs = 7000,
} = {}) {
  const cache = new Map<string, CachedQuota>();

  return async (rec: StorageQuotaRecord): Promise<QuotaInfo | null> => {
    if (rec.enabled === false || (rec.type !== "onedrive" && rec.type !== "gdrive")) return null;

    const startedAt = now();
    const cached = cache.get(rec.id);
    if (cached && cached.type === rec.type && cached.updatedAt === rec.updatedAt && cached.expiresAt > startedAt) {
      return cached.quota;
    }
    for (const [id, entry] of cache) {
      if (entry.expiresAt <= startedAt) cache.delete(id);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let quota: QuotaInfo | null = null;
    try {
      quota = await Promise.race([
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
        fetchQuota(rec.id),
      ]);
    } catch {
      // The public response falls back to the last stored quota.
    } finally {
      clearTimeout(timer);
    }

    cache.set(rec.id, {
      quota,
      type: rec.type,
      updatedAt: rec.updatedAt,
      expiresAt: now() + CACHE_TTL_MS,
    });
    return quota;
  };
}

export const refreshStorageQuota = createStorageQuotaRefresher();
