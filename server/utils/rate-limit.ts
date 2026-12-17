import { createHash } from "node:crypto";
import { mutateJson, readJson } from "../sync/r2-bucket";
import { getBlobBinding } from "../sync/runtime";

export const AUTH_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_MAX_FAILURES = 5;

export function authRetryAfter(start: number, now = Date.now()) {
  return Math.max(1, Math.ceil((start + AUTH_WINDOW_MS - now) / 1000));
}

export type AuthScope = "web" | "dav" | "mcp";

export function authFailKey(scope: AuthScope, ip: string) {
  const hash = createHash("sha256").update(ip || "unknown").digest("hex");
  return `.folder/auth/limits/${scope}/${hash}.json`;
}

const localFailures = new Map<string, FailureRecord>();
const MAX_LOCAL_KEYS = 4096;

export type FailureRecord = {
  count: number;
  start: number;
};

export function evaluateFailure(
  rec: FailureRecord | null,
  now = Date.now()
): { count: number; start: number; limited: boolean; expired: boolean } {
  if (!rec) {
    return { count: 0, start: now, limited: false, expired: true };
  }
  if (now - rec.start > AUTH_WINDOW_MS) {
    return { count: 0, start: now, limited: false, expired: true };
  }
  return {
    count: rec.count,
    start: rec.start,
    limited: rec.count >= AUTH_MAX_FAILURES,
    expired: false,
  };
}

export async function getAuthFailureState(
  scope: AuthScope,
  ip: string,
  now = Date.now()
) {
  const key = authFailKey(scope, ip);
  const bucket = getBlobBinding();
  try {
    const record = bucket ? (await readJson<FailureRecord>(bucket, key))?.value : localFailures.get(key);
    return evaluateFailure(record ?? null, now);
  } catch {
    return unavailable(now);
  }
}

function unavailable(now: number) {
  return evaluateFailure({ count: AUTH_MAX_FAILURES, start: now }, now);
}

export async function assertNotRateLimited(scope: AuthScope, ip: string) {
  return getAuthFailureState(scope, ip);
}

function increment(record: FailureRecord | null, now: number): FailureRecord {
  const state = evaluateFailure(record, now);
  return { count: Math.min(AUTH_MAX_FAILURES, state.count + 1), start: state.start };
}

export async function recordAuthFailure(scope: AuthScope, ip: string, now = Date.now()) {
  const key = authFailKey(scope, ip);
  const bucket = getBlobBinding();
  if (!bucket) {
    const next = increment(localFailures.get(key) ?? null, now);
    localFailures.delete(key);
    localFailures.set(key, next);
    if (localFailures.size > MAX_LOCAL_KEYS) localFailures.delete(localFailures.keys().next().value!);
    return evaluateFailure(next, now);
  }

  let state = evaluateFailure(null, now);
  try {
    await mutateJson<FailureRecord>(bucket, key, current => {
      const previous = current?.value ?? null;
      state = evaluateFailure(increment(previous, now), now);
      if (evaluateFailure(previous, now).limited) return "skip";
      return { create: !current, value: { count: state.count, start: state.start } };
    });
    return state;
  } catch {
    return unavailable(now);
  }
}

export async function clearAuthFailures(scope: AuthScope, ip: string) {
  const key = authFailKey(scope, ip);
  const bucket = getBlobBinding();
  if (!bucket) {
    localFailures.delete(key);
    return;
  }
  try {
    await mutateJson<FailureRecord>(bucket, key, current => {
      if (!current?.value.count || evaluateFailure(current.value).expired) return "skip";
      return { create: false, value: { count: 0, start: Date.now() - AUTH_WINDOW_MS - 1 } };
    });
  } catch {
    console.warn("Could not clear authentication failure count");
  }
}

export function clientIp(event: any) {
  try {
    const headers = event?.headers;
    const get =
      headers?.get?.bind(headers) ??
      ((name: string) => headers?.[name] ?? headers?.[name.toLowerCase()]);
    return (
      get?.("cf-connecting-ip") ||
      get?.("CF-Connecting-IP") ||
      getRequestIP(event) ||
      "unknown"
    );
  } catch {
    return "unknown";
  }
}
