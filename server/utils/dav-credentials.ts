import { randomBytes, randomUUID } from "node:crypto";
import type { DavCredential, UserRecord } from "../storage/types";
import { getJson } from "../storage/kv";
import { keys } from "../storage/keys";
import { decryptSecret, encryptSecret, getStorageSecret } from "./storage-secret";
import { tError } from "./i18n";

export async function encryptDavPassword(event: Parameters<typeof tError>[0], password: unknown) {
  if (typeof password !== "string" || password.length === 0) {
    throw createError({ status: 400, message: tError(event, "settings.davPasswordRequired") });
  }
  const secret = getStorageSecret();
  if (!secret) {
    throw createError({ status: 503, message: tError(event, "settings.davSecretMissing") });
  }
  return encryptSecret(password, secret);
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

export function randomDavPassword() {
  return randomBytes(32).toString("base64url");
}

export async function generateDavCredential(note: string, password = randomDavPassword(), event?: Parameters<typeof tError>[0]) {
  const credential: DavCredential = {
    id: randomUUID(),
    note,
    createdAt: Date.now(),
    enabled: true,
    encryptedPassword: await encryptDavPassword(event, password),
  };
  return { credential, password };
}

export async function davSettings(user: UserRecord, reveal = false) {
  const credentials = await Promise.all((user.davCredentials ?? []).map(async (credential) => {
    const { id, note, createdAt, enabled, encryptedPassword } = credential;
    return {
      id, note, createdAt, enabled,
      encrypted: Boolean(encryptedPassword),
      password: reveal ? await openDavPassword(credential) : null,
    };
  }));
  return {
    username: (await getJson<string>(keys.davDisplayName())) ?? user.id,
    credentials,
  };
}
