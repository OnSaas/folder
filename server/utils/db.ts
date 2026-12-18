import { assertObjectName } from "./object-path";
import { backgroundTask, type BackgroundTask } from "./background";
import { readDirectory } from "../storage/file-index";
import { filePreview } from "../../shared/utils/file-preview";
import { cleanPath } from "../../shared/utils/helper";
import { ulid } from "ulidx";
import type { FileRecord } from "../storage/types";
import { bucketRepository } from "../repositories/bucket";
import { assertLiveParent, fileRepository } from "../repositories/file";
import { favoriteRepository } from "../repositories/favorite";
import { tError } from "./i18n";
import { getDriver, type ObjectMeta } from "../storage/drivers";
import { copyNewBlob, removeCopiedSource, sameObjectVersion } from "./blob";
import { trashTree } from "../../shared/utils/autoclean";
import { withFileMutationLock } from "./file-mutation-lock";
import { toDisplayPath } from "./namespace";
import { planRestore } from "./restore-plan";
import { paginateList } from "./pagination";
import { sortFiles } from "./file-sort";
import {
  measureFolderTree,
  type FolderMeasure,
} from "./folder-measure";
import { isHiddenUserPath } from "./state-folder";
import { getBlobBinding } from "../sync/runtime";

function rejectReserved(bucketName: string, fullPath: string) {
  if (!isHiddenUserPath(bucketName, fullPath)) return;
  throw createError({ status: 400, message: "The name .folder is reserved at the system root" });
}

function fail(status: number, key: string): never {
  throw createError({ status, message: tError(useEvent(), key) });
}

type QueryString = Record<string, unknown>;

export function toApiFile(file: FileRecord, extra: Record<string, unknown> = {}) {
  return {
    id: file.id,
    name: file.name,
    path: toDisplayPath(file.bucketName, file.path),
    objectPath: file.path,
    type: file.type,
    contentType: file.contentType,
    size: file.size,
    preview: toDisplayPreview(file.bucketName, file.preview),
    count: file.count,
    dimensions: file.dimensions,
    bucketName: file.bucketName,
    userId: file.userId,
    parentId: file.parentId,
    metadata: file.metadata,
    storageId: file.storageId || "primary",
    trashKey: file.trashKey || null,
    bodyMissing: file.bodyMissing || undefined,
    createdAt: new Date(file.createdAt),
    updatedAt: new Date(file.updatedAt),
    deletedAt: file.deletedAt ? new Date(file.deletedAt) : null,
    ...extra,
  };
}

function toDisplayPreview(bucketName: string, preview?: string | null) {
  if (!preview) return preview ?? null;
  try {
    const parsed = JSON.parse(preview);
    if (Array.isArray(parsed)) {
      return JSON.stringify(parsed.map((p) => toDisplayPath(bucketName, String(p))));
    }
  } catch {
    // single path
  }
  return toDisplayPath(bucketName, preview);
}

function paginate<T>(list: T[], queryString: QueryString) {
  const page = Number(queryString.page || 1);
  if (page <= 0) {
    fail(404, "errors.invalidRequest");
  }
  return paginateList(list, page);
}

export const getBucketSize = async (bucketName: string, schedule?: BackgroundTask) => {
  const bucket = await bucketRepository.getByName(bucketName);
  if (!bucket) return 0;
  const files = await fileRepository.listByUser(bucket.userId, schedule);
  return files
    .filter((file) => file.bucketName === bucketName && file.type !== "folder" && !file.deletedAt)
    .reduce((sum, file) => sum + (file.size || 0), 0);
};

export const getUserBucket = async (userId: string) => {
  try {
    const bucket = await bucketRepository.getByUser(userId);
    if (!bucket) return null;
    const size = await getBucketSize(bucket.name);
    return { ...bucket, size };
  } catch (error) {
    console.log(error);
    return null;
  }
};

async function withFavorite(userId: string, files: FileRecord[], favoriteIds?: readonly string[], schedule?: BackgroundTask) {
  const favs = favoriteIds ?? await favoriteRepository.list(userId, schedule);
  const set = new Set(favs);
  return files.map((file) =>
    toApiFile(file, { isFavorite: set.has(file.id) ? new Date() : null })
  );
}

async function folderExtras(bucketName: string, files: FileRecord[],
  children = (id: string, schedule?: BackgroundTask): readonly FileRecord[] | Promise<FileRecord[]> => fileRepository.listChildren(bucketName, id, schedule),
  schedule?: BackgroundTask,
) {
  const extras = new Map<string, FolderMeasure>();
  for (const file of files) {
    if (file.type !== "folder" || file.deletedAt) continue;
    extras.set(
      file.id,
      await measureFolderTree(file.id, async (id) => {
        const kids = await children(id, schedule);
        return kids.map((kid) => ({
          id: kid.id,
          type: kid.type,
          size: kid.size,
          deletedAt: kid.deletedAt,
        }));
      })
    );
  }
  return extras;
}

function applyFolderExtras<T extends { id: string }>(
  rows: T[],
  extras: Map<string, FolderMeasure>
) {
  return rows.map((row) => {
    const extra = extras.get(row.id);
    return extra ? { ...row, count: extra.count, folderBytes: extra.folderBytes } : row;
  });
}

async function presentFiles(userId: string, bucketName: string, files: FileRecord[],
  children?: Parameters<typeof folderExtras>[2], favoriteIds?: readonly string[], schedule?: BackgroundTask,
) {
  const [rows, extras] = await Promise.all([
    withFavorite(userId, files, favoriteIds, schedule),
    folderExtras(bucketName, files, children, schedule),
  ]);
  return applyFolderExtras(rows, extras);
}

function applyFileFilters(list: FileRecord[], queryString: QueryString) {
  let next = list.filter((file) => !file.deletedAt);
  if (queryString["filters[contentType]"]) {
    next = next.filter(
      (file) => file.contentType === queryString["filters[contentType]"]
    );
  }
  return next;
}

// @ts-ignore
export const getFiles = async (event, bucketName: string, userId: string) => {
  const queryString = getQuery(event) as QueryString;
  const params = getRouterParams(event);
  const parentId = (params.id as string) || "root";
  const blob = getBlobBinding();
  const directory = blob ? await readDirectory(blob, bucketName, parentId, backgroundTask(event)) : null;
  let list = directory ? directory.records : await fileRepository.listChildren(bucketName, parentId);
  list = list.filter((file) => file.userId === userId && !isHiddenUserPath(bucketName, file.path));
  list = applyFileFilters(list, queryString);
  const sorted = sortFiles(list, queryString);
  const page = paginate(sorted, queryString);
  if (directory) {
    const rows = await withFavorite(userId, page.data, directory.favorites[userId] ?? []);
    const extras = new Map<string, FolderMeasure>(Object.entries(directory.measures));
    return { data: applyFolderExtras(rows, extras), nextPage: page.nextPage };
  }
  return {
    data: await presentFiles(userId, bucketName, page.data),
    nextPage: page.nextPage,
  };
};

export const getFile = async (
  bucketName: string,
  path: string,
  deletedAt?: Date
) => {
  if (deletedAt) {
    const bucket = await bucketRepository.getByName(bucketName);
    if (!bucket) return null;
    const trash = await fileRepository.listTrash(bucket.userId);
    const match = trash.find(
      (file) =>
        file.bucketName === bucketName &&
        file.path === path &&
        file.deletedAt &&
        Math.abs(file.deletedAt - deletedAt.getTime()) < 1000
    );
    return match ? toApiFile(match) : null;
  }
  const file = await fileRepository.getByPath(bucketName, path);
  return file ? toApiFile(file) : null;
};

export const getFolder = async (id: string) => {
  const file = await fileRepository.get(id);
  return file ? toApiFile(file) : null;
};

export const ensurePath = async (
  bucketName: string,
  fullPath: string,
  userId: string,
  isFile?: boolean
) => {
  fullPath = cleanPath(fullPath);
  rejectReserved(bucketName, fullPath);
  const pathSegments = fullPath.split("/");
  if (isFile) pathSegments.pop();
  let current = { id: "root", path: "" };
  if (pathSegments.length > 1) {
    current.path = pathSegments[0];
    for (let i = 1; i < pathSegments.length; i++) {
      current.path = current.path
        ? `${current.path}/${pathSegments[i]}`
        : pathSegments[i];
      const folderExists = await fileRepository.getByPath(bucketName, current.path);
      if (!folderExists) {
        const folderId = ulid() as string;
        const now = Date.now();
        await fileRepository.create({
          id: folderId,
          name: pathSegments[i],
          path: current.path,
          type: "folder",
          contentType: "folder",
          size: 0,
          preview: null,
          dimensions: null,
          count: 0,
          parentId: current.id,
          bucketName,
          userId,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        });
        current.id = folderId;
      } else {
        if (folderExists.type !== "folder") {
          fail(400, "errors.pathConflict");
        }
        current.id = folderExists.id;
        current.path = folderExists.path;
      }
    }
  }
  return current;
};

export const insertUpdateFile = async (
  bucketName: string,
  parentId: string,
  data: any
) => {
  const { userId } = data;
  const path = cleanPath(data.fullPath);
  rejectReserved(bucketName, path);
  const existing = await fileRepository.getByPath(bucketName, path);
  if (existing) {
    return toApiFile(
      await fileRepository.update({
        ...existing,
        size: data.size,
        etag: data.etag,
        updatedAt: Date.now(),
      }, existing)
    );
  }
  const parent = await ensurePath(bucketName, path, userId, true);
  const classification = filePreview({ name: path, contentType: data.contentType, size: data.size });
  const fileType = classification.type;
  const preview = classification.kind === "image" ? path : null;
  if (preview) {
    await setFolderThumbnail(parent.id, preview);
  }
  const now = Date.now();
  const created = await fileRepository.create({
    id: ulid() as string,
    name: path.split("/").pop() || "",
    path,
    type: fileType,
    size: data.size,
    etag: data.etag,
    contentType: data.contentType,
    dimensions: data.dimensions,
    preview,
    count: 0,
    userId,
    bucketName,
    parentId: parent.id,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await updateCount(parent.id);
  return toApiFile(created);
};

export const getParent = async (bucketName: string, id: string) => {
  let parent = { path: bucketName, id: "root" };
  if (id && id !== "root") {
    const folder = await fileRepository.get(id);
    if (folder && !folder.deletedAt && folder.type === "folder" && folder.bucketName === bucketName) {
      parent = { path: folder.path, id: folder.id };
    } else {
      fail(404, "errors.folderNotFound");
    }
  }
  return parent;
};

export const searchFiles = async (bucketName: string, query: string, requestedLimit = 50, userId?: string, schedule?: BackgroundTask) => {
  const ownerId = userId ?? (await bucketRepository.getByName(bucketName))?.userId;
  const q = query.trim().toLowerCase();
  if (!ownerId || !q) return [];
  const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 50;
  return fileRepository.selectByUser(ownerId, file => {
    if (file.bucketName !== bucketName || file.deletedAt || isHiddenUserPath(bucketName, file.path) ||
        !file.name.toLowerCase().includes(q)) return;
    return { id: file.id, name: file.name, path: toDisplayPath(bucketName, file.path), type: file.type, size: file.size };
  }, limit, schedule);
};

export const setFavorite = async (userId: string, fileId: string) => {
  await favoriteRepository.add(userId, fileId);
  return { success: true };
};

export const unsetFavorite = async (userId: string, fileId: string) => {
  await favoriteRepository.remove(userId, fileId);
  return { success: true };
};

export const ensureFile = async (bucketName: string, id: string) => {
  const file = await fileRepository.get(id);
  if (!file || file.bucketName !== bucketName) {
    fail(404, "errors.fileNotFound");
  }
  return toApiFile(file);
};

export const getBreadcrumb = async (bucketName: string, path: string) => {
  if (!path || path === bucketName) return [];
  const pathSegments = path.split("/");
  const pathsToQuery: string[] = [];
  for (let i = 1; i <= pathSegments.length; i++) {
    const currentPath = pathSegments.slice(0, i).join("/");
    if (currentPath && currentPath !== bucketName) pathsToQuery.push(currentPath);
  }
  const ordered = [];
  for (const currentPath of pathsToQuery) {
    const file = await fileRepository.getByPath(bucketName, currentPath);
    if (file) {
      ordered.push({
        id: file.id,
        name: file.name,
      });
    }
  }
  return ordered;
};

export const getFavorites = async (event: any, bucketName: string, userId: string) => {
  const queryString = getQuery(event) as QueryString;
  const schedule = backgroundTask(event);
  const ids = await favoriteRepository.list(userId, schedule);
  const files = (await fileRepository.getMany(ids, schedule)).filter(
    (file) => file.bucketName === bucketName && !file.deletedAt && !isHiddenUserPath(bucketName, file.path)
  );
  const sorted = sortFiles(files, queryString);
  const page = paginate(sorted, queryString);
  return {
    data: await presentFiles(userId, bucketName, page.data, undefined, undefined, schedule),
    nextPage: page.nextPage,
  };
};

export const getRecent = async (event: any, userId: string) => {
  const queryString = getQuery(event) as QueryString;
  const schedule = backgroundTask(event);
  const files = (await fileRepository.listByUser(userId, schedule)).filter(
    (file) => !file.deletedAt && !isHiddenUserPath(file.bucketName, file.path)
  );
  const sorted = sortFiles(files, { ...queryString, sortBy: "updatedAt", order: "desc" });
  const page = paginate(sorted, queryString);
  const bucketName = page.data[0]?.bucketName || "";
  return {
    data: bucketName
      ? await presentFiles(userId, bucketName, page.data, undefined, undefined, schedule)
      : await withFavorite(userId, page.data, undefined, schedule),
    nextPage: page.nextPage,
  };
};

export const getNestedFolders = async (bucketName: string, userId: string, schedule?: BackgroundTask) => {
  const folders = (await fileRepository.listByUser(userId, schedule)).filter(
    (file) =>
      file.bucketName === bucketName && file.type === "folder" && !file.deletedAt &&
      !isHiddenUserPath(bucketName, file.path)
  );
  if (folders.length > 0) return makeNested(folders, "root");
  return [];
};

export const makeNested = (list: FileRecord[], parentId: string): any[] => {
  return list
    .filter((item) => item.parentId === parentId)
    .map((item) => ({
      id: item.id,
      path: toDisplayPath(item.bucketName, item.path),
      label: item.name,
      icon: "lucide:folder",
      children: makeNested(list, item.id),
    }));
};

export const updateContentType = async (id: string, contentType: string) => {
  const file = await fileRepository.get(id);
  if (!file) return;
  return fileRepository.update({ ...file, contentType }, file);
};

export const setFolderThumbnail = async (id: string, previewUrl: string) => {
  if (id === "root") return;
  const folder = await fileRepository.get(id);
  if (folder && folder.type === "folder") {
    let previews: string[] = [];
    if (folder.preview) {
      try {
        const parsed = JSON.parse(folder.preview);
        if (Array.isArray(parsed)) previews = parsed;
      } catch {
        previews = [];
      }
    }
    if (!previews.includes(previewUrl) && previews.length < 4) {
      previews.push(previewUrl);
      await fileRepository.update(
        { ...folder, preview: JSON.stringify(previews) },
        folder
      );
    }
  }
};

export const updateCount = async (id: string) => {
  if (id === "root") return;
  const folder = await fileRepository.get(id);
  if (!folder) return;
  await fileRepository.update({ ...folder, count: (folder.count || 0) + 1 }, folder);
};

export const getFilesRecursive = async (bucketName: string, items: string[]) => {
  return fileRepository.listRecursiveIds(bucketName, items);
};

export async function moveRecordsToTrash(
  bucketName: string,
  records: FileRecord[],
  options?: { retention: true; eligible: (file: FileRecord) => Promise<ObjectMeta | null> },
) {
  const entries: { before: FileRecord; next: FileRecord }[] = [];
  const failed: { file: FileRecord; error: unknown }[] = [];
  const sources = new Map<string, ObjectMeta>();
  const deletedAt = Date.now();
  const trashBatchId = ulid();
  for (const item of records) {
    if (item.bucketName !== bucketName || item.deletedAt) continue;
    try {
      const expected = options ? await options.eligible(item) : undefined;
      if (options && (!expected || (item.etag && expected.etag !== item.etag))) {
        throw new Error("File changed before trash move");
      }
      const trashKey = item.type === "folder" ? null : `.trash/${bucketName}/.batches/${trashBatchId}/${item.id}`;
      const copy = trashKey ? await copyNewBlob(item.path, trashKey, expected ?? item.etag) : undefined;
      if (copy) sources.set(item.id, copy.source);
      entries.push({ before: item, next: {
        ...item, deletedAt, trashKey, trashEtag: copy?.target.etag, trashVersion: copy?.target.version, trashBatchId,
        updatedAt: deletedAt, trashReason: options?.retention ? "retention" : null,
      } });
    } catch (error) {
      failed.push({ file: item, error });
    }
  }
  // An incomplete recursive delete must leave the live parent tree intact.
  if (!options && failed.length) return { moved: [], failed };
  const ready: typeof entries = [];
  for (const entry of entries) {
    try {
      const expected = sources.get(entry.before.id);
      if (expected) {
        const current = await getDriver().head(expected.path);
        if (!current || !sameObjectVersion(current, expected)) throw new Error("Source changed before trash commit");
      }
      ready.push(entry);
    } catch (error) {
      failed.push({ file: entry.before, error });
    }
  }
  if (!options && failed.length) return { moved: [], failed };
  const saved = await fileRepository.markTrashed(ready);
  for (const file of saved.committed) {
    const source = sources.get(file.id);
    if (!source) continue;
    try {
      await removeCopiedSource(source);
    } catch (error) {
      failed.push({ file, error });
    }
  }
  return { moved: saved.committed, failed: [...failed, ...saved.failed] };
}

export const deleteFiles = async (bucketName: string, items: string[]) => {
  const records = await fileRepository.getMany(await getFilesRecursive(bucketName, items));
  const result = await moveRecordsToTrash(bucketName, records);
  if (result.failed.length) throw result.failed[0].error;
  return { success: true, deleted: result.moved.length };
};

export const restoreFiles = (bucketName: string, ids: string[]) =>
  withFileMutationLock(`trash:${bucketName}`, () => restoreTrashSelection(bucketName, ids));

async function restoreTrashSelection(bucketName: string, ids: string[]) {
  const requested = (await fileRepository.getMany(ids)).filter(
    (file) => file.bucketName === bucketName
  );
  const userId = requested[0]?.userId;
  if (!userId) return { success: true, restored: 0 };

  const trash = (await fileRepository.listTrash(userId)).filter(
    (file) => file.bucketName === bucketName && file.deletedAt
  );
  const byId = new Map<string, FileRecord>();
  for (const file of trash) byId.set(file.id, file);
  for (const file of requested) byId.set(file.id, file);

  for (const file of requested) {
    let parentId = file.parentId;
    const seen = new Set<string>();
    while (parentId && parentId !== "root" && !seen.has(parentId)) {
      seen.add(parentId);
      let parent = byId.get(parentId);
      if (!parent) {
        parent = (await fileRepository.get(parentId)) ?? undefined;
        if (parent) byId.set(parent.id, parent);
      }
      if (!parent?.deletedAt) break;
      parentId = parent.parentId;
    }
  }

  const plan = planRestore({
    bucketName,
    requestedIds: ids,
    records: [...byId.values()],
    trash,
    livePaths: new Set(),
  });
  if (!plan.ok) fail(409, "errors.restoreConflict");

  const ordered = plan.orderedIds
    .map((id) => byId.get(id))
    .filter((file): file is FileRecord => Boolean(file));

  const original = new Map(ordered.map(file => [file.id, { ...file }]));
  for (const file of ordered) {
    if (file.trashReason !== "retention" || file.parentId === "root") continue;
    const parent = byId.get(file.parentId) ?? await fileRepository.get(file.parentId);
    if (parent?.type === "folder" && (!parent.bucketName || parent.bucketName === bucketName)) {
      const desired = `${parent.path}/${file.name}`;
      const desiredDisplay = cleanPath(toDisplayPath(bucketName, desired));
      if (cleanPath(toDisplayPath(bucketName, file.path)) !== desiredDisplay) {
        file.path = file.path.startsWith(`${bucketName}/`)
          ? `${bucketName}/${desiredDisplay}`
          : desiredDisplay;
      }
    }
  }

  const paths = new Set<string>();
  for (const file of ordered) {
    if (paths.has(file.path)) fail(409, "errors.restoreConflict");
    paths.add(file.path);
    const live = await fileRepository.getByPath(bucketName, file.path);
    if (live && live.id !== file.id) fail(409, "errors.restoreConflict");
    if (file.type !== "folder" && !file.trashKey) fail(400, "errors.cantMove");
  }

  for (const file of ordered) {
    const [claimed] = await fileRepository.claimTrash([original.get(file.id)!], "restoring");
    let source: ObjectMeta | undefined;
    try {
      const copy = file.trashKey ? await copyNewBlob(file.trashKey, file.path, file.trashEtag, file.trashVersion) : undefined;
      source = copy?.source;
      const next = { ...claimed, path: file.path, deletedAt: null, trashKey: null, trashReason: null,
        trashBatchId: null, trashState: null, trashEtag: undefined, trashVersion: undefined, etag: copy?.target.etag };
      await fileRepository.update(next, claimed, true);
    } catch (error) {
      if (claimed.trashState === "restoring") {
        await fileRepository.update({ ...claimed, trashState: null }, claimed, true);
      }
      throw error;
    }
    if (source) await removeCopiedSource(source);
  }
  return { success: true, restored: ordered.length };
}

export const getTrashed = async (event: any, userId: string) => {
  const queryString = getQuery(event) as QueryString;
  const files = (await fileRepository.listTrash(userId, backgroundTask(event))).filter(file => !isHiddenUserPath(file.bucketName, file.path));
  const sorted = [...files].sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
  const page = paginate(sorted, queryString);
  const extras = new Map<string, FolderMeasure>();
  for (const file of page.data) {
    if (file.type !== "folder") continue;
    const tree = trashTree(file, sorted.filter(row => row.bucketName === file.bucketName));
    extras.set(file.id, {
      count: tree.filter(child => child.parentId === file.id).length,
      folderBytes: tree.reduce((bytes, child) => bytes + (child.type === "folder" ? 0 : child.size || 0), 0),
    });
  }
  return {
    data: applyFolderExtras(
      page.data.map((file) => toApiFile(file)),
      extras
    ),
    nextPage: page.nextPage,
  };
};

export async function deleteTrashBlob(file: FileRecord) {
  // Legacy path-only tombstones do not establish ownership of a mutable key.
  if (file.type === "folder" || !file.trashKey) return;
  if (!file.trashKey.startsWith(".trash/")) throw new Error("Invalid trash object key");
  const driver = getDriver();
  const current = await driver.head(file.trashKey);
  if (!current) return;
  if ((file.trashEtag && file.trashEtag !== current.etag) ||
      (file.trashVersion && file.trashVersion !== current.version)) throw new Error("Trash body changed");
  await driver.delete(file.trashKey);
}

export const purgeTrashed = (bucketName: string, userId: string, ids: string[] | "all") =>
  withFileMutationLock(`trash:${bucketName}`, () => purgeTrashSelection(bucketName, userId, ids));

async function purgeTrashSelection(bucketName: string, userId: string, ids: string[] | "all") {
  const trash = (await fileRepository.listTrash(userId)).filter(
    (file) => file.bucketName === bucketName && file.deletedAt
  );
  const requested = ids === "all"
    ? trash
    : ids.map((id) => trash.find((file) => file.id === id)).filter((file): file is FileRecord => Boolean(file));
  if (ids !== "all" && requested.length !== ids.length) fail(404, "errors.fileNotFound");
  const selected = ids === "all" ? trash : requested.flatMap(file => trashTree(file, trash));
  const victims = new Map(selected.map(file => [file.id, file]));
  if (!victims.size) return { success: true, deleted: 0 };
  // Children go first so a failed subtree remains reachable on retry.
  const depth = (file: FileRecord) => {
    const parents = new Set([file.id]);
    let parent = victims.get(file.parentId);
    while (parent && !parents.has(parent.id)) {
      parents.add(parent.id);
      parent = victims.get(parent.parentId);
    }
    return parents.size;
  };
  const ordered = [...victims.values()].sort((a, b) => depth(b) - depth(a));
  for (const file of ordered) {
    if (file.trashKey && trash.some(other => other.id !== file.id && other.trashKey === file.trashKey)) {
      fail(409, "errors.cantDelete");
    }
  }
  const claimed = await fileRepository.claimTrash(ordered, "purging");
  const done: FileRecord[] = [];
  try {
    for (const file of claimed) {
      await deleteTrashBlob(file);
      done.push(file);
    }
  } finally {
    if (done.length) await fileRepository.purgeMany(done, true);
    if (!getBlobBinding()) {
      for (const file of done) await favoriteRepository.remove(file.userId, file.id);
    }
  }
  return { success: true, deleted: done.length };
}

async function relocateFile(file: FileRecord, path: string, parentId: string, name: string) {
  const repositoryRows = await fileRepository.listByUser(file.userId);
  const byId = new Map(repositoryRows.map(row => [row.id, row]));
  assertLiveParent(byId, file, parentId);
  if (path === file.path && parentId === file.parentId) return { success: true };
  rejectReserved(file.bucketName, path);
  if (await fileRepository.getByPath(file.bucketName, path)) fail(409, "errors.targetExists");

  const records = file.type === "folder"
    ? await fileRepository.getMany(await fileRepository.listRecursiveIds(file.bucketName, [file.id]))
    : [];
  const entries = [{ before: file, next: { ...file, path, parentId, name } }];
  for (const child of records) {
    if (child.id === file.id || child.deletedAt) continue;
    if (!child.path.startsWith(file.path + "/")) fail(409, "errors.cantMove");
    entries.push({ before: child, next: { ...child, path: path + child.path.slice(file.path.length) } });
  }
  const sources: ObjectMeta[] = [];
  for (const { before, next } of entries) {
    if (before.type === "folder" || before.path === next.path) continue;
    const copied = await copyNewBlob(before.path, next.path, before.etag);
    sources.push(copied.source);
    next.etag = copied.target.etag;
    if (before.preview === before.path) next.preview = next.path;
  }
  for (const source of sources) {
    const current = await getDriver().head(source.path);
    if (!current || !sameObjectVersion(current, source)) fail(409, "errors.cantMove");
  }
  await fileRepository.relocate(entries);
  for (const source of sources) await removeCopiedSource(source);
  return { success: true };
}

export const renameFile = async (bucketName: string, fileId: string, name: string) => {
  const file = await fileRepository.get(fileId);
  if (!file || file.deletedAt || file.bucketName !== bucketName) fail(404, "errors.fileNotFound");
  const parentPath = file.path.split("/").slice(0, -1).join("/");
  assertObjectName(name);
  const newPath = parentPath ? `${parentPath}/${name}` : name;
  return relocateFile(file, newPath, file.parentId, name);
};

export const moveFile = async (bucketName: string, fileId: string, parentId: string, name?: string) => {
  const file = await fileRepository.get(fileId);
  if (!file || file.deletedAt || file.bucketName !== bucketName) fail(404, "errors.fileNotFound");
  const parent = await getParent(bucketName, parentId);
  const newPath = `${parent.path}/${assertObjectName(name ?? file.name)}`;
  return relocateFile(file, newPath, parent.id, name ?? file.name);
};

export const copyFileItem = async (
  bucketName: string,
  fileId: string,
  name: string
) => {
  const file = await fileRepository.get(fileId);
  if (!file || file.deletedAt || file.bucketName !== bucketName) {
    fail(404, "errors.fileNotFound");
  }
  const parentPath = file.path.split("/").slice(0, -1).join("/");
  assertObjectName(name);
  const newPath = parentPath ? `${parentPath}/${name}` : name;
  if (newPath === file.path) return toApiFile(file);
  rejectReserved(bucketName, newPath);
  const conflict = await fileRepository.getByPath(bucketName, newPath);
  if (conflict) {
    fail(400, "errors.nameExists");
  }
  if (file.type === "folder") fail(400, "errors.cantCopy");
  const copied = await copyNewBlob(file.path, newPath, file.etag);
  const now = Date.now();
  const created = await fileRepository.create({
    ...file,
    id: ulid() as string,
    name,
    path: newPath,
    etag: copied.target.etag,
    recoveredFromBody: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await updateCount(file.parentId);
  return toApiFile(created);
};
