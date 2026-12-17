import { getStoredDriver } from "../storage/drivers";
import type { BackgroundTask } from "./background";
import type { QuotaInfo } from "../storage/drivers/types";
import type { StorageRecord } from "../storage/types";

const CACHE_TTL_MS = 5 * 60 * 1000;
const FAILURE_TTL_MS = 30_000;
const MAX_ENTRIES = 256;

type StorageQuotaRecord = Pick<StorageRecord, "id" | "type" | "enabled" | "updatedAt" | "secret"> & Partial<Pick<StorageRecord, "config">>;
type CachedQuota = {
  quota: QuotaInfo | null;
  type: StorageRecord["type"];
  updatedAt: number;
  expiresAt: number;
  secret?: StorageRecord["secret"];
  pending?: Promise<QuotaInfo | null>;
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

async function fetchStoredQuota(rec: StorageQuotaRecord) {
  if (rec.type !== "onedrive" && rec.type !== "gdrive") return null;
  // Reuse the cached stored driver so refresh-token rotation is persisted.
  const driver = await getStoredDriver(rec.id);
  return driver.caps.quota && driver.quota ? driver.quota() : null;
}

export function createStorageQuotaRefresher({
  now = Date.now,
  fetchQuota = fetchStoredQuota,
  timeoutMs = 7000,
} = {}) {
  const cache = new Map<string, CachedQuota>();

  async function load(rec: StorageQuotaRecord) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
        fetchQuota(rec),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function refresh(rec: StorageQuotaRecord, schedule: BackgroundTask): QuotaInfo | null;
  function refresh(rec: StorageQuotaRecord): QuotaInfo | null | Promise<QuotaInfo | null>;
  function refresh(rec: StorageQuotaRecord, schedule?: BackgroundTask) {
    if (rec.enabled === false || (rec.type !== "onedrive" && rec.type !== "gdrive")) return null;

    let entry = cache.get(rec.id);
    if (!entry || entry.type !== rec.type || entry.updatedAt !== rec.updatedAt || entry.secret !== rec.secret) {
      entry = { quota: null, type: rec.type, updatedAt: rec.updatedAt, secret: rec.secret, expiresAt: -Infinity };
      cache.delete(rec.id);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(rec.id, entry);
    }
    if (entry.expiresAt > now()) return entry.quota;

    const current = entry;
    current.pending ??= load(rec).then(quota => {
      if (quota) current.quota = quota;
      current.expiresAt = now() + (quota ? CACHE_TTL_MS : FAILURE_TTL_MS);
      current.pending = undefined;
      return current.quota;
    });
    if (!schedule) return current.pending;
    schedule(current.pending);
    return current.quota;
  }
  return refresh;
}

export const refreshStorageQuota = createStorageQuotaRefresher();
