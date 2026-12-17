import { randomBytes, randomUUID } from "node:crypto";
import type { DavCredential, UserRecord } from "../storage/types";
import { getJson, setJson } from "../storage/kv";
import { keys } from "../storage/keys";
import { decryptSecret, encryptSecret, getStorageSecret } from "./storage-secret";
import { parsePasswordHash, sha256Hex, timingSafeEqual, verifyPassword } from "./password";
import { tError } from "./i18n";
import { readDavLastUsedAt } from "./dav-usage";

export const DAV_USERNAME_MAX = 128;

export function randomDavPassword() {
  return randomBytes(32).toString("base64url");
}

export function parseDavNote(note: unknown) {
  if (typeof note !== "string") return null;
  const trimmed = note.trim();
  if (!trimmed || trimmed.length > 120) return null;
  return trimmed;
}

export function inspectDavUsername(username: unknown):
  | { ok: true; value: string }
  | { ok: false; reason: "required" | "invalid" } {
  if (typeof username !== "string" || !username.trim()) return { ok: false, reason: "required" };
  const value = username.trim();
  if (value.length > DAV_USERNAME_MAX || value.includes(":") || /[\u0000-\u001f\u007f]/.test(value)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, value };
}

// Reuses storage-secret AES-GCM. A missing NUXT_STORAGE_SECRET (and the session
// password fallback) fails closed: nothing is written, and callers return 503.
export async function encryptDavPassword(password: string) {
  if (password.length === 0) {
    const err = new Error("empty dav password") as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  const secret = getStorageSecret();
  if (!secret) {
    const err = new Error("storage secret is not configured") as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return encryptSecret(password, secret);
}

export async function sealDavPassword(event: Parameters<typeof tError>[0], password: string) {
  try {
    return await encryptDavPassword(password);
  } catch (err: any) {
    if (err?.statusCode === 400) {
      throw createError({ status: 400, message: tError(event, "settings.davPasswordRequired") });
    }
    if (err?.statusCode === 503) {
      throw createError({ status: 503, message: tError(event, "settings.davSecretMissing") });
    }
    throw err;
  }
}

export async function openDavPassword(credential: DavCredential) {
  if (!credential.encryptedPassword) return null;
  const secret = getStorageSecret();
  if (!secret) return null;
  try {
    return await decryptSecret(credential.encryptedPassword, secret);
  } catch {
    return null;
  }
}

export async function davPasswordMatches(credential: DavCredential, password: string) {
  if (!password) return false;
  if (credential.encryptedPassword) {
    const plain = await openDavPassword(credential);
    if (plain !== null && timingSafeEqual(plain, password)) return true;
  }
  const stored = credential.hash;
  if (!stored) return false;
  if (timingSafeEqual(await sha256Hex(password), stored)) return true;
  return Boolean(parsePasswordHash(stored) && await verifyPassword(password, stored));
}

export async function generateDavCredential(note: string, password = randomDavPassword()) {
  const credential: DavCredential = {
    id: randomUUID(),
    note,
    createdAt: Date.now(),
    enabled: true,
    encryptedPassword: await encryptDavPassword(password),
  };
  return { credential, password };
}

const DEFAULT_DAV_USERNAME = "folder";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// The old default was the user ID. Read it as "folder" without writing over a
// concurrent settings edit. Explicit saves mark the name, including UUIDs.
export async function davDisplayUsername(userId: string) {
  const stored = await getJson<string | { username: string }>(keys.davDisplayName());
  if (typeof stored === "string" && stored.trim()) {
    return stored === userId && UUID.test(stored) ? DEFAULT_DAV_USERNAME : stored;
  }
  return typeof stored === "object" && stored?.username
    ? stored.username
    : DEFAULT_DAV_USERNAME;
}

export async function setDavDisplayUsername(username: string) {
  await setJson(keys.davDisplayName(), { username });
  return username;
}

export async function davSettings(user: UserRecord, reveal = false) {
  const credentials = await Promise.all((user.davCredentials ?? []).map(async (credential) => {
    const legacy = !credential.encryptedPassword;
    const password = reveal && credential.encryptedPassword ? await openDavPassword(credential) : null;
    return {
      id: credential.id,
      note: credential.note,
      createdAt: credential.createdAt,
      lastUsedAt: await readDavLastUsedAt(user.id, credential),
      enabled: credential.enabled,
      legacy,
      viewable: password !== null,
      password,
    };
  }));
  return {
    username: await davDisplayUsername(user.id),
    credentials,
  };
}
