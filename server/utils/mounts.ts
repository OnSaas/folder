import { isStateEntry } from "./state-folder";
import { storageRepository } from "../repositories/storage";
import { getStoredDriver } from "../storage/drivers";
import { assertMountPath, parentObjectPath, pathToId, sanitizeObjectPath } from "./object-path";
import { assertStorageEnabled } from "./storages";
import type { StorageDriver } from "../storage/drivers/types";
import type { StorageRecord } from "../storage/types";

const LIST_CACHE_TTL_MS = 60_000;
const LIST_CACHE_LIMIT = 128;
type Listing = {
  items: { id: string; name: string; type: string; size: number; updatedAt: number; storageId: string; path: string }[];
  cursor?: string;
};
const listCache = new Map<string, { expires: number; payload: Listing }>();

export async function resolveMount(mountPath: string) {
  const rec = await storageRepository.getByMount(assertMountPath(mountPath));
  if (!rec || rec.id === "primary") {
    throw createError({ status: 404, message: "Mount not found" });
  }
  assertStorageEnabled(rec);
  const driver = await getStoredDriver(rec.id);
  return { rec, driver };
}

export function mountObjectPath(raw: string | null | undefined) {
  const path = sanitizeObjectPath(raw);
  if (isStateEntry(path)) throw createError({ status: 400, message: "This name is reserved at the storage root" });
  return path;
}

export async function cachedList(rec: StorageRecord, driver: StorageDriver, path: string, cursor?: string) {
  const prefix = mountObjectPath(path);
  const cacheKey = JSON.stringify([rec.id, rec.updatedAt, prefix]);
  if (!cursor) {
    const hit = listCache.get(cacheKey);
    if (hit && hit.expires > Date.now()) return hit.payload;
  }
  if (!driver.list) throw createError({ status: 400, message: "Driver cannot list" });
  const result = await driver.list(prefix, { cursor, limit: 200 });
  const items = result.items.filter(item => !isStateEntry(item.path)).map((item) => ({
    id: pathToId(item.path),
    name: item.path.split("/").filter(Boolean).pop() || item.path,
    type: item.isDir ? "folder" : "file",
    size: item.size,
    updatedAt: item.updatedAt,
    storageId: rec.id,
    path: item.path,
  }));
  const payload = { items, cursor: result.cursor };
  if (!cursor) {
    listCache.delete(cacheKey);
    if (listCache.size >= LIST_CACHE_LIMIT) listCache.delete(listCache.keys().next().value!);
    listCache.set(cacheKey, { payload, expires: Date.now() + LIST_CACHE_TTL_MS });
  }
  return payload;
}

export async function invalidateList(rec: StorageRecord, path: string) {
  const prefix = sanitizeObjectPath(path);
  const parent = parentObjectPath(prefix);
  for (const target of [prefix, parent, ""]) {
    listCache.delete(JSON.stringify([rec.id, rec.updatedAt, target]));
  }
}

export function assertWritable(rec: StorageRecord) {
  if (rec.readOnly) throw createError({ status: 403, message: "Mount is read-only" });
}

export async function relocateObject(mountPath: string, fromRaw: string, toRaw: string, copy: boolean) {
  const from = mountObjectPath(fromRaw);
  const to = mountObjectPath(toRaw);
  const { rec, driver } = await resolveMount(mountPath);
  assertWritable(rec);
  if (copy) {
    if (!driver.copy) throw createError({ status: 400, message: "Driver cannot copy" });
    await driver.copy(from, to);
  } else if (driver.move) {
    await driver.move(from, to);
  } else if (driver.copy) {
    await driver.copy(from, to);
    await driver.delete(from);
  } else {
    throw createError({ status: 400, message: "Driver cannot move" });
  }
  await invalidateList(rec, from);
  await invalidateList(rec, parentObjectPath(to));
  return { ok: true };
}
