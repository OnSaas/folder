import { mutateJson, readJson } from "./r2-bucket";
import { getSyncQueue, sendSyncMessage } from "./queue";
import { getBlobBinding } from "./runtime";
import type { SyncStore } from "./store";

export const SYNC_TICK_MIN_SECONDS = 300;
export const SYNC_TICK_MAX_SECONDS = 6 * 60 * 60;
const KEY = ".folder/sync/scheduler.json";
const CLAIM_MS = 60_000;
const STALE_MS = 2 * SYNC_TICK_MIN_SECONDS * 1000;

type SchedulerState = {
  failures: number;
  nextAt: number;
  lastTickAt?: number;
  token?: string;
  claimUntil?: number;
  claimant?: string;
};

const empty: SchedulerState = { failures: 0, nextAt: 0 };

export async function getSchedulerState() {
  const bucket = getBlobBinding();
  const state = bucket ? (await readJson<SchedulerState>(bucket, KEY))?.value ?? empty : empty;
  return { failures: state.failures, nextAt: state.nextAt, lastTickAt: state.lastTickAt };
}

async function publishTick(store: SyncStore, now: number, outcome?: {
  token: string;
  claimant: string;
  failed: boolean;
}) {
  const bucket = getBlobBinding();
  if (!bucket || !getSyncQueue()) return;
  const enabled = await store.countEnabledJobs();
  const token = crypto.randomUUID();
  let delay = 0;
  let previous: SchedulerState = empty;
  const reserved = await mutateJson<SchedulerState>(bucket, KEY, current => {
    previous = current?.value ?? empty;
    if (outcome) {
      if (previous.token !== outcome.token || previous.claimant !== outcome.claimant) return "skip";
    } else {
      if (!enabled || (previous.nextAt > 0 && previous.nextAt + STALE_MS > now) ||
          (previous.claimUntil ?? 0) > now) return "skip";
    }
    const failures = outcome ? (outcome.failed ? previous.failures + 1 : 0) : previous.failures;
    delay = enabled ? Math.min(SYNC_TICK_MAX_SECONDS, SYNC_TICK_MIN_SECONDS * 2 ** Math.min(10, failures)) : 0;
    return { create: !current, value: {
      failures, nextAt: delay ? now + delay * 1000 : 0,
      lastTickAt: outcome ? now : previous.lastTickAt,
      token: delay ? token : undefined,
    } };
  });
  if (reserved !== "ok" || !delay) return;
  try {
    if (!await sendSyncMessage({ type: "tick", token }, { delaySeconds: delay })) {
      throw new Error("Missing sync queue");
    }
  } catch (error) {
    await mutateJson<SchedulerState>(bucket, KEY, current => {
      if (current?.value.token !== token) return "skip";
      return { create: false, value: outcome
        ? { ...previous, claimUntil: 0, claimant: undefined }
        : { ...previous, nextAt: 0, token: undefined } };
    });
    throw error;
  }
}

export async function ensureSchedulerTick(store: SyncStore, now = Date.now()) {
  await publishTick(store, now);
}

export async function runQueuedTick(store: SyncStore, token: string, work: () => Promise<unknown>) {
  const bucket = getBlobBinding();
  if (!bucket) throw new Error("Missing scheduler storage");
  const claimant = crypto.randomUUID();
  const claimed = await mutateJson<SchedulerState>(bucket, KEY, current => {
    if (current?.value.token !== token) return "skip";
    if ((current.value.claimUntil ?? 0) > Date.now()) return "conflict";
    return { create: false, value: { ...current.value, claimUntil: Date.now() + CLAIM_MS, claimant } };
  });
  if (claimed === "skip") return;
  if (claimed === "conflict") throw new Error("Scheduler tick is already being processed");
  let failed = false;
  try {
    await work();
  } catch (error) {
    failed = true;
    console.warn("Sync scheduler tick failed", error instanceof Error ? error.name : "error");
  }
  await publishTick(store, Date.now(), { token, claimant, failed });
}
