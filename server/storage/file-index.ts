import type { BackgroundTask } from "../utils/background";
import { FOLDER_MEASURE_BUDGET, type FolderMeasure } from "../utils/folder-measure";
import { deletePrefix, pause, putJson, quotedEtag, readJson, readText, SyncStateConflictError, type FolderBucket } from "../sync/r2-bucket";
import { ETAG_RETRY_LIMIT } from "../sync/r2-layout";
import type { FileRecord } from "./types";
import { isHiddenUserPath } from "../utils/state-folder";

export const FILE_INDEX_KEY = ".folder/index.json";
export const FILE_INDEX_TTL_MS = 5_000;
export const L2_INDEX_KEY = ".folder/index-l2.json";
export const DIRECTORY_SHARD_PREFIX = ".folder/index/dir/";
const DIRECTORY_TTL_MS = FILE_INDEX_TTL_MS;

export type FileIndex = {
  version: 1;
  updatedAt: number;
  records: FileRecord[];
  favorites: Record<string, string[]>;
};

export type DirectoryListing = {
  records: FileRecord[];
  measures: Record<string, FolderMeasure>;
};

export type L2Index = {
  indexEtag?: string;
  version: 1;
  updatedAt: number;
  buckets: Record<string, { dirs: Record<string, DirectoryListing> }>;
  favorites: Record<string, string[]>;
};

export type DirectoryShard = {
  indexEtag?: string;
  version: 1;
  updatedAt: number;
  bucketName: string;
  parentId: string;
  records: FileRecord[];
  measures: Record<string, FolderMeasure>;
  favorites: Record<string, string[]>;
};

export type DirectoryRead = DirectoryListing & {
  favorites: Record<string, string[]>;
  source: "l2" | "shard";
};

type Lookup = {
  document: FileIndex | null;
  byId: Map<string, FileRecord>;
  byPath: Map<string, FileRecord>;
  children: Map<string, FileRecord[]>;
  byUser: Map<string, FileRecord[]>;
  trash: Map<string, FileRecord[]>;
};

export const indexKey = (bucket: string, value: string) => JSON.stringify([bucket, value]);
export const directoryShardKey = (bucketName: string, parentId: string) =>
  `${DIRECTORY_SHARD_PREFIX}${encodeURIComponent(bucketName)}/${encodeURIComponent(parentId)}.json`;

type Snapshot = { expires: number; etag: string; lookup: Lookup };
type CacheEntry = { snapshot?: Snapshot; pending?: Promise<Lookup>; retryAt?: number };
const cache = new WeakMap<FolderBucket, CacheEntry>();

type DirectorySnapshot<T> = { expires: number; etag: string; value: T };
type DirectorySlot<T> = { snapshot?: DirectorySnapshot<T>; pending?: Promise<T>; retryAt?: number };
type DirectoryMemory = { l2?: DirectorySlot<L2Index>; shards: Map<string, DirectorySlot<DirectoryShard>> };
const directoryCache = new WeakMap<FolderBucket, DirectoryMemory>();
// An unchanged L2 can serve as the base for the next local patch without a
// write just to replace its source ETag. Both ETags must still match.
const unchangedL2 = new WeakMap<FolderBucket, { source: string; storage: string }>();

function directoryMemory(bucket: FolderBucket): DirectoryMemory {
  let entry = directoryCache.get(bucket);
  if (!entry) {
    entry = { shards: new Map() };
    directoryCache.set(bucket, entry);
  }
  return entry;
}

function append(map: Map<string, FileRecord[]>, key: string, record: FileRecord) {
  const rows = map.get(key);
  if (rows) rows.push(record);
  else map.set(key, [record]);
}

function lookup(document: FileIndex | null): Lookup {
  const result: Lookup = {
    document, byId: new Map(), byPath: new Map(), children: new Map(), byUser: new Map(), trash: new Map(),
  };
  for (const raw of document?.records ?? []) {
    if (isHiddenUserPath(raw.bucketName, raw.path)) continue;
    const { visibility: _visibility, sharedCount: _sharedCount, ...file } = raw as FileRecord & {
      visibility?: unknown;
      sharedCount?: unknown;
    };
    result.byId.set(file.id, file);
    append(result.byUser, file.userId, file);
    if (file.deletedAt) {
      append(result.trash, file.userId, file);
    } else {
      result.byPath.set(indexKey(file.bucketName, file.path), file);
      append(result.children, indexKey(file.bucketName, file.parentId), file);
    }
  }
  return result;
}

function cloneFavorites(favorites: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [userId, ids] of Object.entries(favorites ?? {})) out[userId] = [...ids];
  return out;
}

function indexedChildren(index: Lookup, bucketName: string, parentId: string) {
  return index.children.get(indexKey(bucketName, parentId)) ?? [];
}

function measureFolder(index: Lookup, bucketName: string, folderId: string): FolderMeasure {
  const direct = indexedChildren(index, bucketName, folderId);
  let remaining = FOLDER_MEASURE_BUDGET - direct.length;
  let bytes = 0;
  let complete = remaining >= 0;
  const walk = (nodes: FileRecord[]) => {
    for (const node of nodes) {
      if (!complete) return;
      if (node.type !== "folder") {
        bytes += node.size || 0;
        continue;
      }
      const kids = indexedChildren(index, bucketName, node.id);
      remaining -= kids.length;
      if (remaining < 0) {
        complete = false;
        return;
      }
      walk(kids);
    }
  };
  if (complete) walk(direct);
  return { count: direct.length, folderBytes: complete ? bytes : null };
}

function buildListing(index: Lookup, bucketName: string, parentId: string): DirectoryListing {
  const records = indexedChildren(index, bucketName, parentId).map(record => ({ ...record }));
  const measures: Record<string, FolderMeasure> = {};
  for (const record of records) {
    if (record.type === "folder" && !record.deletedAt) {
      measures[record.id] = measureFolder(index, bucketName, record.id);
    }
  }
  return { records, measures };
}

function buildL2FromLookup(index: Lookup): L2Index {
  const buckets: L2Index["buckets"] = {};
  const bucketNames = new Set<string>();
  for (const record of index.byId.values()) bucketNames.add(record.bucketName);
  for (const bucketName of bucketNames) {
    const dirs: Record<string, DirectoryListing> = {};
    const root = buildListing(index, bucketName, "root");
    dirs.root = root;
    for (const record of root.records) {
      if (record.type === "folder" && !record.deletedAt) {
        dirs[record.id] = buildListing(index, bucketName, record.id);
      }
    }
    buckets[bucketName] = { dirs };
  }
  return {
    version: 1,
    updatedAt: index.document?.updatedAt ?? Date.now(),
    buckets,
    favorites: cloneFavorites(index.document?.favorites),
  };
}

function buildShardFromLookup(index: Lookup, bucketName: string, parentId: string, updatedAt: number): DirectoryShard {
  return {
    version: 1,
    updatedAt,
    bucketName,
    parentId,
    ...buildListing(index, bucketName, parentId),
    favorites: cloneFavorites(index.document?.favorites),
  };
}

export async function readFileIndex(bucket: FolderBucket, fresh = false, schedule?: BackgroundTask) {
  if (fresh) return lookup((await readJson<FileIndex>(bucket, FILE_INDEX_KEY))?.value ?? null);
  let entry = cache.get(bucket);
  if (!entry) {
    entry = {};
    cache.set(bucket, entry);
  }
  const previous = entry.snapshot;
  const now = Date.now();
  if (previous && previous.expires > now) return previous.lookup;
  const current = entry;
  if (previous && schedule) {
    if (!current.retryAt || current.retryAt <= now) {
      schedule(refresh().catch(() => {
        current.retryAt = Date.now() + FILE_INDEX_TTL_MS;
      }));
    }
    return previous.lookup;
  }
  const result = await refresh();
  // An in-flight read from before a local write must not repopulate the cache
  // or satisfy a blocking read with its old result.
  return cache.get(bucket) === current ? result : readFileIndex(bucket, false, schedule);

  function refresh() {
    current.pending ??= (async () => {
      // R2 returns metadata without a body when the conditional GET matches.
      const object = await bucket.get(FILE_INDEX_KEY, previous?.etag
        ? { onlyIf: { etagDoesNotMatch: previous.etag.replace(/^"|"$/g, "") } }
        : undefined);
      const etag = quotedEtag(object);
      const unchanged = object && etag && etag === previous?.etag &&
        !object.body && !object.text && !object.arrayBuffer;
      const text = object && !unchanged ? await readText(object) : "";
      const result = unchanged ? previous.lookup : lookup(text ? JSON.parse(text) as FileIndex : null);
      current.snapshot = { expires: Date.now() + FILE_INDEX_TTL_MS, etag, lookup: result };
      current.retryAt = undefined;
      return result;
    })().finally(() => { current.pending = undefined; });
    return current.pending;
  }
}

export function invalidateFileIndex(bucket: FolderBucket) {
  cache.delete(bucket);
}

function parseL2(text: string): L2Index | null {
  try {
    const value = JSON.parse(text) as L2Index;
    if (!value || value.version !== 1 || !value.buckets || typeof value.buckets !== "object") return null;
    return { ...value, favorites: cloneFavorites(value.favorites) };
  } catch {
    return null;
  }
}

function parseShard(text: string, bucketName: string, parentId: string): DirectoryShard | null {
  try {
    const value = JSON.parse(text) as DirectoryShard;
    if (!value || value.version !== 1 || value.bucketName !== bucketName ||
        value.parentId !== parentId || !Array.isArray(value.records)) return null;
    return { ...value, measures: value.measures ?? {}, favorites: cloneFavorites(value.favorites) };
  } catch {
    return null;
  }
}

type VersionedCache = { indexEtag?: string };

async function publishCache<T extends VersionedCache>(
  bucket: FolderBucket, key: string, value: T, previousEtag: string,
) {
  // Read the destination ETag first. If a newer publisher wins after the
  // source check, the destination CAS rejects this write.
  if (quotedEtag(await bucket.head(FILE_INDEX_KEY)) !== value.indexEtag) return "";
  return await putJson(bucket, key, value, previousEtag || "*") ?? "";
}

async function readDirectoryCache<T extends VersionedCache>(
  bucket: FolderBucket,
  key: string,
  slot: DirectorySlot<T>,
  parse: (text: string) => T | null,
  build: (view: Lookup) => T,
  schedule?: BackgroundTask,
  revalidate = false,
): Promise<T> {
  const previous = slot.snapshot;
  const now = Date.now();
  if (!revalidate && previous && previous.expires > now) return previous.value;
  if (!revalidate && previous && schedule) {
    if (!slot.retryAt || slot.retryAt <= now) schedule(refresh().catch(() => {
      slot.retryAt = Date.now() + DIRECTORY_TTL_MS;
    }));
    return previous.value;
  }
  try {
    return await refresh();
  } catch (error) {
    if (previous) return previous.value;
    throw error;
  }

  function refresh() {
    slot.pending ??= (async () => {
      const indexEtag = quotedEtag(await bucket.head(FILE_INDEX_KEY));
      if (previous && previous.value.indexEtag === indexEtag && previous.etag) {
        previous.expires = Date.now() + DIRECTORY_TTL_MS;
        return previous.value;
      }
      const object = await bucket.get(key);
      const etag = quotedEtag(object);
      const cached = object ? parse(await readText(object)) : null;
      if (cached?.indexEtag === indexEtag) {
        slot.snapshot = { value: cached, etag, expires: Date.now() + DIRECTORY_TTL_MS };
        return cached;
      }

      const source = await readIndexSource(bucket);
      if (!source && indexEtag) throw new Error("File index disappeared during cache rebuild");
      const value = { ...build(lookup(source?.value ?? null)), indexEtag: source?.etag ?? "" };
      // An absent index is an empty view, but a failed read throws before any write.
      const written = source ? await publishCache(bucket, key, value, etag).catch(() => "") : "";
      slot.snapshot = { value, etag: written, expires: written ? Date.now() + DIRECTORY_TTL_MS : 0 };
      slot.retryAt = undefined;
      return value;
    })().finally(() => { slot.pending = undefined; });
    return slot.pending;
  }
}

async function readIndexSource(bucket: FolderBucket) {
  const object = await bucket.get(FILE_INDEX_KEY);
  if (!object) return null;
  const value = JSON.parse(await readText(object)) as FileIndex;
  if (value?.version !== 1 || !Array.isArray(value.records) || !quotedEtag(object)) {
    throw new Error("Invalid file index");
  }
  return { etag: quotedEtag(object), value };
}

export async function readL2Index(bucket: FolderBucket, schedule?: BackgroundTask, revalidate = false) {
  const memory = directoryMemory(bucket);
  return readDirectoryCache(bucket, L2_INDEX_KEY, memory.l2 ??= {}, parseL2, buildL2FromLookup, schedule, revalidate);
}

export async function readDirectoryShard(
  bucket: FolderBucket, bucketName: string, parentId: string, schedule?: BackgroundTask, revalidate = false,
) {
  const memory = directoryMemory(bucket);
  const key = directoryShardKey(bucketName, parentId);
  let slot = memory.shards.get(key);
  if (!slot) {
    slot = {};
    memory.shards.set(key, slot);
  }
  return readDirectoryCache(bucket, key, slot, text => parseShard(text, bucketName, parentId),
    view => buildShardFromLookup(view, bucketName, parentId, view.document?.updatedAt ?? 0), schedule, revalidate);
}

/**
 * Reads the direct children and folder measures for one directory.
 * Root and first-level folders come from the compact L2 snapshot; deeper
 * directories use their own lazily-built R2 shard.
 */
export async function readDirectory(
  bucket: FolderBucket,
  bucketName: string,
  parentId: string,
  schedule?: BackgroundTask,
  revalidate = false,
): Promise<DirectoryRead> {
  const l2 = await readL2Index(bucket, schedule, revalidate);
  const listing = l2.buckets[bucketName]?.dirs[parentId];
  if (listing) return { ...listing, favorites: l2.favorites, source: "l2" };
  const shard = await readDirectoryShard(bucket, bucketName, parentId, schedule, revalidate);
  return {
    records: shard.records,
    measures: shard.measures,
    favorites: shard.favorites,
    source: "shard",
  };
}

function affectedDirectories(before: FileIndex | null, after: FileIndex) {
  const affected = new Map<string, Set<string>>();
  const beforeMap = new Map((before?.records ?? []).map(record => [record.id, record]));
  const afterMap = new Map(after.records.map(record => [record.id, record]));

  function trace(record: FileRecord | undefined, records: Map<string, FileRecord>) {
    if (!record || record.deletedAt || isHiddenUserPath(record.bucketName, record.path)) return;
    let parents = affected.get(record.bucketName);
    if (!parents) affected.set(record.bucketName, parents = new Set());
    let parentId = record.parentId;
    const seen = new Set<string>();
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      parents.add(parentId);
      parentId = records.get(parentId)?.parentId ?? "";
    }
  }

  for (const [id, record] of afterMap) {
    const previous = beforeMap.get(id);
    if (record === previous) continue;
    trace(previous, beforeMap);
    trace(record, afterMap);
  }
  for (const [id, record] of beforeMap) {
    if (!afterMap.has(id)) trace(record, beforeMap);
  }
  return affected;
}

async function syncDirectoryIndexes(
  bucket: FolderBucket, before: FileIndex | null, beforeEtag: string, index: FileIndex, indexEtag: string,
) {
  const affected = affectedDirectories(before, index);
  const favoritesChanged = JSON.stringify(before?.favorites ?? {}) !== JSON.stringify(index.favorites);
  if (!affected.size && !favoritesChanged) return;

  const stored = await bucket.get(L2_INDEX_KEY);
  const previous = stored ? parseL2(await readText(stored)) : null;
  const view = lookup(index);
  const storageEtag = quotedEtag(stored);
  const known = unchangedL2.get(bucket);
  const canPatch = previous && (previous.indexEtag === beforeEtag ||
    (known?.source === beforeEtag && known.storage === storageEtag));
  const l2 = canPatch
    ? { ...previous, buckets: { ...previous.buckets }, favorites: cloneFavorites(index.favorites), updatedAt: index.updatedAt }
    : buildL2FromLookup(view);
  let l2Changed = !previous || JSON.stringify(previous.favorites) !== JSON.stringify(l2.favorites);
  if (canPatch) {
    for (const [bucketName, parents] of affected) {
      const oldDirs = previous.buckets[bucketName]?.dirs;
      const root = buildListing(view, bucketName, "root");
      const dirs: Record<string, DirectoryListing> = { root };
      l2Changed ||= JSON.stringify(oldDirs?.root) !== JSON.stringify(root);
      for (const folder of root.records) {
        if (folder.type !== "folder") continue;
        const old = oldDirs?.[folder.id];
        if (old && !parents.has(folder.id)) {
          dirs[folder.id] = old;
          continue;
        }
        const listing = buildListing(view, bucketName, folder.id);
        dirs[folder.id] = listing;
        l2Changed ||= JSON.stringify(old) !== JSON.stringify(listing);
      }
      l2.buckets[bucketName] = { dirs };
    }
  } else if (previous && !l2Changed) {
    l2Changed = JSON.stringify(previous.buckets) !== JSON.stringify(l2.buckets);
  }
  l2.indexEtag = indexEtag;
  if (l2Changed) {
    await publishCache(bucket, L2_INDEX_KEY, l2, storageEtag);
  } else {
    unchangedL2.set(bucket, { source: indexEtag, storage: storageEtag });
  }

  for (const [bucketName, parentIds] of affected) {
    for (const parentId of parentIds) {
      if (parentId === "root" || l2.buckets[bucketName]?.dirs[parentId]) continue;
      const key = directoryShardKey(bucketName, parentId);
      const previousEtag = quotedEtag(await bucket.head(key));
      const shard = { ...buildShardFromLookup(view, bucketName, parentId, index.updatedAt), indexEtag };
      await publishCache(bucket, key, shard, previousEtag);
    }
  }
}

export function clearDirectoryIndexMemory(bucket: FolderBucket) {
  directoryCache.delete(bucket);
}

export async function resetDirectoryIndexes(bucket: FolderBucket) {
  directoryCache.delete(bucket);
  try {
    await bucket.delete(L2_INDEX_KEY);
    await deletePrefix(bucket, DIRECTORY_SHARD_PREFIX);
  } catch {
    // Caches rebuild lazily on the next read.
  }
}

// Mutation callbacks replace records and favorite arrays instead of editing
// their contents in place, so unchanged rows retain identity for the diff.
export async function changeFileIndex(bucket: FolderBucket, change: (index: FileIndex) => void) {
  for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
    const current = await readIndexSource(bucket);
    const before = current?.value ?? null;
    const value: FileIndex = {
      version: 1, updatedAt: Date.now(), records: [...before?.records ?? []], favorites: { ...before?.favorites },
    };
    change(value);
    const etag = await putJson(bucket, FILE_INDEX_KEY, value, current?.etag ?? "*");
    if (etag) {
      invalidateFileIndex(bucket);
      clearDirectoryIndexMemory(bucket);
      try {
        await syncDirectoryIndexes(bucket, before, current?.etag ?? "", value, etag);
      } catch {
        // Readers repair derived objects against the committed index.
      }
      return;
    }
    if (attempt < ETAG_RETRY_LIMIT) await pause(attempt);
  }
  throw new SyncStateConflictError();
}

/** Prefer the ID assigned by the normal writer if maintenance saw its body first. */
export function putIndexRecord(index: FileIndex, record: FileRecord) {
  const recovered = index.records.find(file => file.id !== record.id && file.recoveredFromBody &&
    file.bucketName === record.bucketName && file.userId === record.userId &&
    (record.deletedAt
      ? file.deletedAt === record.deletedAt && file.trashKey === record.trashKey
      : !file.deletedAt && file.path === record.path));
  if (recovered) {
    index.records = index.records.filter(file => file.id !== recovered.id);
    const favorites = index.favorites[record.userId];
    if (favorites?.includes(recovered.id)) {
      index.favorites[record.userId] = [...new Set(favorites.map(id => id === recovered.id ? record.id : id))];
    }
  }
  const position = index.records.findIndex(file => file.id === record.id);
  if (position < 0) index.records.push(record);
  else index.records[position] = record;
}
