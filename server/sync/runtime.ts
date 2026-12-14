import type { SyncStore } from "./store";
import { D1SyncStore, type D1Database } from "./d1";
import { MemorySyncStore } from "./store";

export function cloudflareEnv(): Record<string, unknown> | null {
  const env = (globalThis as { __env__?: Record<string, unknown> }).__env__;
  return env && typeof env === "object" ? env : null;
}

export function getD1Binding(): D1Database | null {
  const candidate = cloudflareEnv()?.SYNC_DB as D1Database | undefined;
  return candidate && typeof candidate.prepare === "function" ? candidate : null;
}

let storeOverride: SyncStore | null = null;

/** Tests (and local simulations) can inject a store without a D1 binding. */
export function setSyncStoreOverride(store: SyncStore | null) {
  storeOverride = store;
}

export function getSyncStore(): SyncStore | null {
  if (storeOverride) return storeOverride;
  const db = getD1Binding();
  return db ? new D1SyncStore(db) : null;
}

export function requireSyncStore(): SyncStore {
  const store = getSyncStore();
  if (!store) {
    const err = new Error(
      "SYNC_DB (D1 binding) is not configured; sync engine is unavailable"
    ) as Error & { statusCode?: number; status?: number };
    err.statusCode = 503;
    err.status = 503;
    throw err;
  }
  return store;
}

export function isMemoryStore(store: SyncStore): boolean {
  return store instanceof MemorySyncStore;
}
