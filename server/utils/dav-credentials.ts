import { randomBytes, randomUUID } from "node:crypto";
import type { DavCredential, UserRecord } from "../storage/types";
import { sha256Hex } from "./password";

export async function generateDavCredential(note: string) {
  const password = randomBytes(32).toString("base64url");
  // Generated passwords have 256 bits of entropy. A fast digest keeps DAV
  // requests inexpensive even when several credentials are enabled.
  const credential: DavCredential = {
    id: randomUUID(),
    note,
    createdAt: Date.now(),
    enabled: true,
    hash: await sha256Hex(password),
  };
  return { credential, password };
}

export function davSettings(user: UserRecord) {
  const credentials = (user.davCredentials ?? []).map(({ id, note, createdAt, enabled }) => ({
    id, note, createdAt, enabled,
  }));
  return {
    username: user.id,
    legacyUsername: user.davUsername !== user.id ? user.davUsername || null : null,
    credentials,
  };
}
