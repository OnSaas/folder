import type { SyncStore } from "./store";
import { R2SyncStore } from "./r2";
import type { FolderBucket } from "./r2-bucket";

export function cloudflareEnv(): Record<string, unknown> | null {
  const env = (globalThis as { __env__?: Record<string, unknown> }).__env__;
  return env && typeof env === "object" ? env : null;
}

export function getBlobBinding(): FolderBucket | null {
  const candidate = cloudflareEnv()?.BLOB as FolderBucket | undefined;
  if (!candidate || typeof candidate.get !== "function" || typeof candidate.put !== "function" || typeof candidate.list !== "function") {
    return null;
  }
  return candidate;
}

const heldLocks = new Map<string, string>();

let storeOverride: SyncStore | null = null;

/** Tests can inject a store without a blob binding. */
export function setSyncStoreOverride(store: SyncStore | null) {
  storeOverride = store;
}

export function getSyncStore(): SyncStore | null {
  if (storeOverride) return storeOverride;
  const blob = getBlobBinding();
  return blob ? new R2SyncStore(blob, undefined, heldLocks) : null;
}

export function requireSyncStore(): SyncStore {
  const store = getSyncStore();
  if (!store) {
    const err = new Error("同步存储未配置，同步引擎不可用") as Error & { statusCode?: number; status?: number };
    err.statusCode = 503;
    err.status = 503;
    throw err;
  }
  return store;
}
