import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { McpKey } from "../storage/types";
import { decryptSecret, encryptSecret, getStorageSecret } from "../utils/storage-secret";
import { timingSafeEqual } from "../utils/password";

export const MAX_MCP_KEYS = 20;
export const MCP_KEY_PATTERN = /^[A-Za-z0-9._~-]{32,128}$/;

function verifier(value: string, secret: string) {
  return createHmac("sha256", secret).update("folder-mcp-key:").update(value).digest("hex");
}

export async function createMcpKey(note: string, value: unknown, secret = getStorageSecret()) {
  const key = value === undefined ? randomBytes(32).toString("base64url") : value;
  if (typeof key !== "string" || !MCP_KEY_PATTERN.test(key)) throw new Error("Invalid MCP key");
  const record: McpKey = {
    id: randomUUID(),
    note,
    createdAt: Date.now(),
    enabled: true,
    encryptedKey: await encryptSecret(key, secret),
    verifier: verifier(key, secret),
  };
  return record;
}

export function acceptsMcpKey(records: McpKey[], value?: string, secret = getStorageSecret()) {
  if (!secret || !value || !MCP_KEY_PATTERN.test(value)) return false;
  const digest = verifier(value, secret);
  let matched = false;
  for (const record of records) {
    if (timingSafeEqual(record.verifier, digest) && record.enabled) matched = true;
  }
  return matched;
}

export async function revealMcpKeys(records: McpKey[] = []) {
  return Promise.all(records.map(async ({ verifier: _, encryptedKey, ...metadata }) => ({
    ...metadata,
    key: await decryptSecret(encryptedKey).catch(() => null),
  })));
}
