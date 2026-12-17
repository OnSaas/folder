import { ulid } from "ulidx";
import type { StorageRecord } from "../storage/types";
import { SCHEMA_VERSION } from "../storage/types";
import { publicStorageQuota } from "./storage-quota";
import type { DriverType, QuotaInfo } from "../storage/drivers/types";
import { storageRepository } from "../repositories/storage";
import { decryptSecret, encryptSecret } from "./storage-secret";
import { assertMountPath } from "./object-path";
import { assertSafeUrl } from "./ssrf";
import { clearDriverCache } from "../storage/drivers";
import { buildDriverFromParts } from "../storage/drivers/factory";

const DRIVER_TYPES: DriverType[] = ["s3", "webdav", "onedrive", "gdrive", "openlist"];

const SENSITIVE_KEY_PATTERN =
  /secret|password|passwd|token|credential|accesskey|privatekey|apikey|api[-_]?key/i;

function scrubConfig(config: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config || {})) {
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    out[key] = value;
  }
  return out;
}

export function toPublicStorage(rec: StorageRecord, liveQuota?: QuotaInfo | null) {
  const quota = publicStorageQuota(rec, liveQuota);
  return {
    id: rec.id,
    name: rec.name,
    type: rec.type,
    mountPath: rec.mountPath,
    readOnly: rec.readOnly,
    enabled: rec.enabled !== false,
    showInSidebar: rec.showInSidebar !== false,
    config: scrubConfig(rec.config),
    status: rec.status,
    lastCheckedAt: rec.lastCheckedAt,
    quota,
    usedBytes: quota?.used ?? rec.usedBytes,
    totalBytes: quota ? quota.total ?? undefined : rec.totalBytes,
    lastError: rec.lastError,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    hasSecret: Boolean(rec.secret),
  };
}

const LEGACY_PRIMARY_NAME = "Primary";

export function displayStorageName(name: string | undefined, primaryName: string) {
  return name === LEGACY_PRIMARY_NAME ? primaryName : name;
}

export function assertStorageEnabled(rec: StorageRecord) {
  if (rec.enabled === false) {
    throw createError({ status: 503, message: `Storage is disabled: ${rec.name || rec.id}` });
  }
}

async function assertSafeEndpoint(type: DriverType, config: Record<string, unknown>) {
  if (type === "s3" || type === "webdav" || type === "openlist") {
    const endpoint = String(config.endpoint || "");
    if (!endpoint) throw createError({ status: 400, message: "Endpoint is required" });
    const url = await assertSafeUrl(endpoint, { allowHttp: config.allowHttp === true });
    if (type === "openlist" && (url.search || url.hash)) {
      throw createError({ status: 400, message: "Use an OpenList instance URL without a query or fragment" });
    }
  }
}

function booleanField(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw createError({ status: 400, message: `${field} must be a boolean` });
  }
  return value;
}

function pick(body: any, existing: StorageRecord | null | undefined, key: string, fallback = "") {
  const value = body[key] ?? body.config?.[key] ?? existing?.config?.[key];
  return value === undefined || value === null ? fallback : String(value);
}

function oauthCredentialsRequired(type: DriverType, useOnlineApi: boolean): never {
  const name = type === "gdrive" ? "Google Drive" : "OneDrive";
  throw createError({
    status: 400,
    message: useOnlineApi ? `请填写 ${name} 刷新令牌` : `请填写 ${name} 客户端 ID、客户端密钥和刷新令牌`,
  });
}

export function secretFromBody(type: DriverType, body: any, useOnlineApi = configFromBody(type, body).useOnlineApi === true) {
  if (type === "s3" && body.accessKeyId && body.secretAccessKey) {
    return { accessKeyId: body.accessKeyId, secretAccessKey: body.secretAccessKey };
  }
  if (type === "webdav" && (body.username || body.password)) {
    return { username: String(body.username || ""), password: String(body.password || "") };
  }
  if (type === "openlist") {
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    const token = String(body.token || "").trim();
    if (!username && !password && !token) return null;
    if (Boolean(username) !== Boolean(password)) {
      throw createError({ status: 400, message: "Enter both the OpenList username and password" });
    }
    return { username, password, token };
  }
  if (type === "onedrive" || type === "gdrive") {
    const refreshToken = String(body.refreshToken || "").trim();
    if (useOnlineApi) return refreshToken ? { refreshToken } : null;
    const clientId = String(body.clientId || "").trim();
    const clientSecret = String(body.clientSecret || "");
    if (!clientId && !clientSecret && !refreshToken) return null;
    if (!clientId || !clientSecret.trim() || !refreshToken) oauthCredentialsRequired(type, false);
    return { clientId, clientSecret, refreshToken };
  }
  return null;
}

export async function buildProbeDriver(body: any, fetchImpl: typeof fetch = fetch) {
  const type = String(body.type || "s3") as DriverType;
  if (!DRIVER_TYPES.includes(type)) {
    throw createError({ status: 400, message: `Unsupported driver: ${type}` });
  }
  const config = configFromBody(type, body, null);
  await assertSafeEndpoint(type, config);
  const secret = secretFromBody(type, body);
  if ((type === "onedrive" || type === "gdrive") && !secret) oauthCredentialsRequired(type, config.useOnlineApi === true);
  if (type === "openlist" && !secret) {
    throw createError({ status: 400, message: "Enter an OpenList username and password or a token" });
  }
  return buildDriverFromParts("probe", type, config, (secret || {}) as Record<string, string>, fetchImpl);
}

export function configFromBody(type: DriverType, body: any, existing?: StorageRecord | null) {
  if (type === "openlist") {
    return {
      endpoint: pick(body, existing, "endpoint").trim(),
      rootPrefix: pick(body, existing, "rootPrefix"),
    };
  }
  if (type === "webdav") {
    return {
      endpoint: pick(body, existing, "endpoint"),
      rootPrefix: pick(body, existing, "rootPrefix"),
      allowHttp: body.allowHttp ?? existing?.config.allowHttp ?? false,
    };
  }
  if (type === "onedrive" || type === "gdrive") {
    return {
      rootPrefix: pick(body, existing, "rootPrefix"),
      ...(type === "gdrive" ? { rootFolderId: pick(body, existing, "rootFolderId") } : {}),
      useOnlineApi: (body.useOnlineApi ?? body.config?.useOnlineApi ?? existing?.config.useOnlineApi) === true,
    };
  }
  return {
    endpoint: pick(body, existing, "endpoint"),
    region: pick(body, existing, "region", "auto"),
    bucket: pick(body, existing, "bucket"),
    forcePathStyle: body.forcePathStyle ?? existing?.config.forcePathStyle ?? true,
    rootPrefix: pick(body, existing, "rootPrefix"),
    allowHttp: body.allowHttp ?? existing?.config.allowHttp ?? false,
    template: body.template || existing?.config.template || "",
  };
}

export async function saveStorageFromBody(body: any, existing?: StorageRecord | null) {
  const mountPath = assertMountPath(String(body.mountPath || existing?.mountPath || ""));
  const name = String(body.name || existing?.name || mountPath);
  const type = String(body.type || existing?.type || "s3") as DriverType;
  if (!DRIVER_TYPES.includes(type)) {
    throw createError({ status: 400, message: `Unsupported driver: ${type}` });
  }
  const taken = await storageRepository.getByMount(mountPath);
  if (taken && taken.id !== existing?.id && taken.id !== "primary") {
    throw createError({ status: 400, message: "Mount path already in use" });
  }
  if (mountPath === "primary") {
    throw createError({ status: 400, message: "Mount path primary is reserved" });
  }
  const config = configFromBody(type, body, existing);
  await assertSafeEndpoint(type, config);
  let secret = existing?.type === type ? existing.secret : null;
  const useOnlineApi = config.useOnlineApi === true;
  let nextSecret = secretFromBody(type, body, useOnlineApi);
  if ((type === "onedrive" || type === "gdrive") && !nextSecret) {
    if (!secret) oauthCredentialsRequired(type, useOnlineApi);
    if (useOnlineApi !== (existing?.config.useOnlineApi === true)) {
      if (!useOnlineApi) oauthCredentialsRequired(type, false);
      const { refreshToken } = JSON.parse(await decryptSecret(secret));
      if (!refreshToken) oauthCredentialsRequired(type, true);
      nextSecret = { refreshToken };
    }
  }
  if (nextSecret) {
    secret = await encryptSecret(JSON.stringify(nextSecret));
  }
  if (type === "openlist" && !secret) {
    throw createError({ status: 400, message: "Enter an OpenList username and password or a token" });
  }
  const now = Date.now();
  const record: StorageRecord = {
    schemaVersion: SCHEMA_VERSION,
    id: existing?.id || (ulid() as string),
    name,
    type,
    mountPath,
    readOnly: Boolean(body.readOnly ?? existing?.readOnly ?? false),
    enabled: body.enabled ?? existing?.enabled ?? true,
    showInSidebar: booleanField(body?.showInSidebar, "showInSidebar", existing?.showInSidebar !== false),
    config,
    secret,
    status: existing?.status || "unknown",
    usedBytes: existing?.usedBytes,
    totalBytes: existing?.totalBytes,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  clearDriverCache();
  if (existing) return storageRepository.update(record, existing);
  return storageRepository.create(record);
}
