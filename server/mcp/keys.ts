import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { McpKey, McpPermission } from "../storage/types";
import { decryptSecret, encryptSecret, getStorageSecret, storageKeyId, storageReadSecrets } from "../utils/storage-secret";
import { timingSafeEqual } from "../utils/password";
import { toolByName, type ToolName } from "./catalog";

export const MAX_MCP_KEYS = 20;
export const MCP_KEY_PATTERN = /^[A-Za-z0-9._~-]{32,128}$/;
export const MCP_PERMISSIONS = ["file-read", "file-write", "credential-admin"] as const;

export function mcpPermission(record: McpKey) {
  return record.permission ?? "credential-admin";
}

export function allowsMcpTool(permission: McpPermission, tool: ToolName) {
  if (permission === "credential-admin") return true;
  if (tool.startsWith("webdav_password_")) return false;
  if (toolByName.get(tool)?.annotations.readOnlyHint) return true;
  return permission === "file-write" && tool.startsWith("file_");
}

function verifier(value: string, secret: string) {
  return createHmac("sha256", secret).update("folder-mcp-key:").update(value).digest("hex");
}

export async function createMcpKey(
  note: string,
  value: unknown,
  secret = getStorageSecret(),
  permission: McpPermission = "file-read",
) {
  const key = value === undefined ? randomBytes(32).toString("base64url") : value;
  if (typeof key !== "string" || !MCP_KEY_PATTERN.test(key)) throw new Error("Invalid MCP key");
  const record: McpKey = {
    id: randomUUID(),
    note,
    createdAt: Date.now(),
    enabled: true,
    permission,
    encryptedKey: await encryptSecret(key, secret),
    verifier: verifier(key, secret),
    verifierKeyId: storageKeyId(secret),
  };
  return record;
}

export function findMcpKey(records: McpKey[], value?: string, secret?: string) {
  if (!value || !MCP_KEY_PATTERN.test(value)) return null;
  const digests = storageReadSecrets(secret).map(candidate => ({
    id: storageKeyId(candidate),
    value: verifier(value, candidate),
  }));
  let matched: McpKey | null = null;
  for (const record of records) {
    for (const digest of digests) {
      if (timingSafeEqual(record.verifier, digest.value) &&
          (!record.verifierKeyId || record.verifierKeyId === digest.id) && record.enabled &&
          (!matched || MCP_PERMISSIONS.indexOf(mcpPermission(record)) < MCP_PERMISSIONS.indexOf(mcpPermission(matched)))) {
        matched = record;
      }
    }
  }
  return matched;
}

export function acceptsMcpKey(records: McpKey[], value?: string, secret?: string) {
  return findMcpKey(records, value, secret) !== null;
}

export function listMcpKeys(records: McpKey[] = []) {
  return records.map(record => ({
    id: record.id,
    note: record.note,
    createdAt: record.createdAt,
    enabled: record.enabled,
    permission: mcpPermission(record),
    mask: "••••••••••••••••",
  }));
}

export async function revealMcpKey(record: McpKey) {
  return decryptSecret(record.encryptedKey).catch(() => null);
}

export async function reencryptMcpKey(record: McpKey) {
  const value = await decryptSecret(record.encryptedKey);
  const secret = getStorageSecret();
  return {
    ...record,
    encryptedKey: await encryptSecret(value, secret),
    verifier: verifier(value, secret),
    verifierKeyId: storageKeyId(secret),
  };
}
