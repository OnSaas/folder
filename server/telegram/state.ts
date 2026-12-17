import { timingSafeEqual } from "node:crypto";
import { DEFAULT_TELEGRAM_EVENTS, type TelegramChat, type TelegramEvent, type TelegramDelivery } from "../../shared/telegram";
import { FAILURE_THRESHOLD } from "../notifications/delivery";
import { mutateJson, putJson, readJson } from "../sync/r2-bucket";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { getBlobBinding } from "../sync/runtime";

const fallback = new MemoryFolderBucket();
const bucket = () => getBlobBinding() ?? fallback;
const root = ".folder/telegram";
const settingsKey = `${root}/settings.json`;
export const BIND_TTL = 10 * 60_000;

type BindCode = { digest: string; expiresAt: number };
export type Settings = {
  credential?: string;
  connection?: string;
  revision?: string;
  enabled: boolean;
  events: TelegramEvent[];
  chat: TelegramChat | null;
  bind?: BindCode;
  edit?: { id: string; expiresAt: number };
};

const defaults = (): Settings => ({ enabled: true, events: [...DEFAULT_TELEGRAM_EVENTS], chat: null });
const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
export const randomHex = (length: number) => hex(crypto.getRandomValues(new Uint8Array(length)));

export async function matchesSecret(received: string, expected: string) {
  if (!received || received.length > 256) return false;
  const [left, right] = await Promise.all([digest(received), digest(expected)]);
  return timingSafeEqual(left, right);
}

export async function createBindCode(now = Date.now()) {
  const code = randomHex(8);
  return { code, bind: { digest: hex(await digest(code)), expiresAt: now + BIND_TTL } };
}

export async function readSettings() {
  return (await readJson<Settings>(bucket(), settingsKey))?.value ?? defaults();
}

function updateSettings(edit: (settings: Settings) => Settings | "skip") {
  return mutateJson<Settings>(bucket(), settingsKey, current => {
    const value = edit(current?.value ?? defaults());
    return value === "skip" ? value : { create: !current, value };
  });
}

// The conditional lease serializes registration/deletion and settings edits across isolates.
export async function editSettings(work: (settings: Settings, save: (next: Settings) => Promise<void>) => Promise<void>) {
  const id = crypto.randomUUID();
  const now = Date.now();
  let locked: Settings | undefined;
  const result = await updateSettings(settings => {
    if (settings.edit && settings.edit.expiresAt > now) return "skip";
    locked = { ...settings, edit: { id, expiresAt: now + 60_000 } };
    return locked;
  });
  const lease = locked?.edit;
  if (result !== "ok" || !locked || !lease) return false;
  try {
    await work(locked, async next => {
      const status = await updateSettings(settings => settings.edit?.id === id ? { ...next, edit: lease } : "skip");
      if (status !== "ok") throw new Error("Telegram settings lease expired");
    });
  } finally {
    await updateSettings(settings => settings.edit?.id === id ? { ...settings, edit: undefined } : "skip");
  }
  return true;
}

export async function consumeBindCode(connection: string, code: string, chat: TelegramChat, now = Date.now) {
  if (!/^[a-f0-9]{16}$/i.test(code)) return false;
  const hashed = await digest(code.toLowerCase());
  const revision = crypto.randomUUID();
  const result = await updateSettings(settings => {
    if (settings.connection !== connection || !settings.enabled || !settings.bind
      || settings.bind.expiresAt <= now() || (settings.edit?.expiresAt ?? 0) > now()) return "skip";
    const expected = Uint8Array.from(settings.bind.digest.match(/../g) ?? [], byte => parseInt(byte, 16));
    if (expected.length !== hashed.length || !timingSafeEqual(expected, hashed)) return "skip";
    return { ...settings, chat, bind: undefined, revision };
  });
  return result === "ok";
}

type DeliveryState = { failures: number; lastDelivery: TelegramDelivery };
const deliveryKey = (revision: string) => `${root}/delivery/${revision}.json`;

export async function readDelivery(revision?: string) {
  const state = revision ? (await readJson<DeliveryState>(bucket(), deliveryKey(revision)))?.value : undefined;
  return { autoDisabled: (state?.failures ?? 0) >= FAILURE_THRESHOLD, lastDelivery: state?.lastDelivery ?? null };
}

export async function recordDelivery(revision: string, lastDelivery: TelegramDelivery, test = false) {
  await mutateJson<DeliveryState>(bucket(), deliveryKey(revision), current => {
    const failures = current?.value.failures ?? 0;
    return {
      create: !current,
      value: {
        failures: test || failures >= FAILURE_THRESHOLD ? failures : lastDelivery.ok ? 0 : failures + 1,
        lastDelivery: current && current.value.lastDelivery.time > lastDelivery.time ? current.value.lastDelivery : lastDelivery,
      },
    };
  });
}

export async function claimNotification(id: string, event: TelegramEvent) {
  // Global per run/event, including rebinds and queue re-entry.
  return Boolean(await putJson(bucket(), `${root}/claims/${encodeURIComponent(id)}-${event}.json`, { time: Date.now() }, "*"));
}
