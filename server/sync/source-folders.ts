import { isFolderDescendant } from "../../shared/utils/sync-scope";
import { fileRepository } from "../repositories/file";
import { getStoredDriver } from "../storage/drivers";
import type { ObjectMeta } from "../storage/drivers/types";
import { keys } from "../storage/keys";
import { getList } from "../storage/kv";
import type { SyncJob } from "../storage/types";
import { toDisplayPath, toObjectPath } from "../utils/namespace";
import { findOwnerBucket } from "../utils/owner";
import { normalizeSyncFolder, scopeError } from "../utils/sync-scope";

const SCOPED_SCAN_PAGE = 12;

function missingFolder(path: string) {
  return scopeError(`Source folder is missing or inaccessible: /${path}`, 404);
}

async function systemDirectory(path: string) {
  const bucket = await findOwnerBucket();
  if (!bucket) {
    if (path) throw missingFolder(path);
    return null;
  }
  if (!path) return { bucket, parentId: "root" };
  const key = toObjectPath(bucket.name, path);
  const folder = await fileRepository.getByPath(bucket.name, key);
  if (folder?.type !== "folder" || folder.path !== key || folder.bucketName !== bucket.name) {
    throw missingFolder(path);
  }
  return { bucket, parentId: folder.id };
}

/** One read-only directory page, shared by the picker and the scoped scanner. */
async function listDirectory(storageId: string, path: string, cursor: string | undefined, limit: number) {
  if (storageId === "primary") {
    const directory = await systemDirectory(path);
    if (!directory) return { items: [] };
    const { bucket, parentId } = directory;
    const ids = await getList(keys.children(bucket.name, parentId));
    const offset = Number(cursor ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw scopeError("Invalid folder page");
    const files = await fileRepository.getMany(ids.slice(offset, offset + limit));
    const items: ObjectMeta[] = files
      .filter(file => !file.deletedAt && file.parentId === parentId && file.bucketName === bucket.name)
      .map(file => ({
        path: toDisplayPath(bucket.name, file.path), isDir: file.type === "folder",
        size: file.size, contentType: file.contentType, updatedAt: file.updatedAt,
      }));
    const next = offset + limit;
    return { items, cursor: next < ids.length ? String(next) : undefined };
  }
  const driver = await getStoredDriver(storageId, { requireEnabled: true });
  if (!driver.list) throw scopeError("This storage cannot list folders");
  const page = driver.listDirectory
    ? await driver.listDirectory(path, { cursor, limit })
    : await driver.list(path, { cursor, limit });
  // S3 represents a folder by its marker or descendants. Other providers may
  // return an empty successful listing for a missing folder, so verify it.
  if (path && !cursor && !page.cursor && !page.items.some(item =>
    item.path === `${path}/` || (item.path === path && item.isDir) || isFolderDescendant(item.path, path)
  ) && !(await driver.head(path))?.isDir) {
    throw missingFolder(path);
  }
  return page;
}

function cleanEntry(item: ObjectMeta, parent: string): ObjectMeta | undefined {
  const path = item.isDir ? item.path.replace(/\/$/, "") : item.path;
  if (!path || path === parent || path.endsWith("/") || (parent && !isFolderDescendant(path, parent))) return;
  if (path === ".trash" || isFolderDescendant(path, ".trash")) return;
  return { ...item, path };
}

export async function listSyncSourceFolders(storageId: string, path: string, cursor?: string) {
  const page = await listDirectory(storageId, path, cursor, 100);
  const folders = new Set<string>();
  for (const raw of page.items) {
    const item = cleanEntry(raw, path);
    if (!item) continue;
    const relative = path ? item.path.slice(path.length + 1) : item.path;
    const separator = relative.indexOf("/");
    if (separator === -1 && !item.isDir) continue;
    const name = relative.split("/")[0];
    const folder = path ? `${path}/${name}` : name;
    try {
      folders.add(normalizeSyncFolder(folder));
    } catch {
      // Paths the sync engine cannot address must not be selectable.
    }
  }
  return { folders: [...folders].sort((a, b) => a.localeCompare(b)), cursor: page.cursor };
}

export async function checkSyncSourceFolder(storageId: string, path: string) {
  try {
    if (storageId === "primary") await systemDirectory(path);
    else await listDirectory(storageId, path, undefined, SCOPED_SCAN_PAGE);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read source folder /${path}: ${cause}`, { cause: error });
  }
}

type DirectoryCursor = { path: string; cursor?: string; offset?: number };

export async function listScopedSourcePage(job: SyncJob, cursor?: string) {
  const pending: DirectoryCursor[] = cursor
    ? JSON.parse(cursor)
    : (job.sourceFolders ?? []).map(path => ({ path })).reverse();
  const current = pending.pop();
  if (!current) return { items: [] };
  const storageId = job.sourceStorageId || "primary";
  let page;
  try {
    page = await listDirectory(storageId, current.path, current.cursor, SCOPED_SCAN_PAGE);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read source folder /${current.path}: ${cause}`, { cause: error });
  }

  // Some drivers return the whole directory even when given a page size.
  const offset = current.offset ?? 0;
  const slice = page.items.slice(offset, offset + SCOPED_SCAN_PAGE);
  const next = offset + slice.length;
  if (next < page.items.length) pending.push({ ...current, offset: next });
  else if (page.cursor) {
    if (page.cursor === current.cursor) throw scopeError(`Could not continue listing source folder /${current.path}`, 502);
    pending.push({ path: current.path, cursor: page.cursor });
  }

  const items: ObjectMeta[] = [];
  for (const raw of slice) {
    const item = cleanEntry(raw, current.path);
    if (!item) continue;
    if (normalizeSyncFolder(item.path) !== item.path) {
      throw scopeError(`Invalid object path in source folder /${current.path}`, 502);
    }
    if (!item.isDir) items.push(item);
    else if (!item.path.slice(current.path.length + 1).includes("/")) pending.push({ path: item.path });
    else throw scopeError(`Unexpected folder in source listing: /${item.path}`, 502);
  }
  return { items, nextCursor: pending.length ? JSON.stringify(pending) : undefined };
}
