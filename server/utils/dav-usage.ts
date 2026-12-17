import { getJson, setJson } from "../storage/kv";
import { keys } from "../storage/keys";
import type { DavCredential } from "../storage/types";
import { sha256Hex } from "./password";

const HOUR = 60 * 60 * 1000;
const pending = new Set<string>();

type Waitable = {
  waitUntil?: (task: Promise<void>) => void;
  context?: { waitUntil?: (task: Promise<void>) => void };
};

async function usageKey(userId: string, credential: DavCredential) {
  // A rotated password gets its own usage history, even if an old request
  // finishes authenticating around the time of the rotation.
  const version = await sha256Hex(JSON.stringify([credential.encryptedPassword, credential.hash]));
  return keys.davUsage(userId, credential.id, version);
}

export async function readDavLastUsedAt(userId: string, credential: DavCredential) {
  try {
    return await getJson<number>(await usageKey(userId, credential));
  } catch {
    return null;
  }
}

export function recordDavUse(event: Waitable, userId: string, credential: DavCredential) {
  const lastUsedAt = Date.now();
  const task = (async () => {
    const key = await usageKey(userId, credential);
    if (pending.has(key)) return;
    pending.add(key);
    try {
      const previous = await getJson<number>(key);
      if (previous !== null && lastUsedAt - previous <= HOUR) return;
      await setJson(key, lastUsedAt);
    } finally {
      pending.delete(key);
    }
  })().catch(() => {
    // Usage is advisory. KV errors should never affect successful DAV auth.
  });

  try {
    if (event.waitUntil) event.waitUntil(task);
    else event.context?.waitUntil?.(task);
  } catch {
    // The update can still finish while the request is active.
  }
}
