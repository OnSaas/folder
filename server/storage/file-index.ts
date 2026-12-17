import type { BackgroundTask } from "../utils/background";
import { FOLDER_MEASURE_BUDGET, type FolderMeasure } from "../utils/folder-measure";
import { deletePrefix, mutateJson, quotedEtag, readJson, readText, type FolderBody, type FolderBucket } from "../sync/r2-bucket";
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
  version: 1;
  updatedAt: number;
  buckets: Record<string, { dirs: Record<string, DirectoryListing> }>;
  favorites: Record<string, string[]>;
};

export type DirectoryShard = {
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

async function writeCacheJson<T>(bucket: FolderBucket, key: string, value: T): Promise<string> {
  const result = await bucket.put(key, JSON.stringify(value), {
    httpMetadata: { contentType: "application/json" },
  });
  return quotedEtag(result);
}

async function loadL2Value(bucket: FolderBucket, slot: DirectorySlot<L2Index>) {
  const previous = slot.snapshot;
  let object: FolderBody | null = null;
  let failed = false;
  try {
    object = await bucket.get(L2_INDEX_KEY, previous?.etag
      ? { onlyIf: { etagDoesNotMatch: previous.etag.replace(/^"|"$/g, "") } }
      : undefined);
  } catch {
    failed = true;
  }
  if (failed && previous) return { value: previous.value, etag: previous.etag };
  let etag = "";
  let value: L2Index | null = null;
  if (object) {
    etag = quotedEtag(object);
    const unchanged = previous && etag && etag === previous.etag &&
      !object.body && !object.text && !object.arrayBuffer;
    if (unchanged) {
      value = previous.value;
    } else {
      try {
        const text = await readText(object);
        value = text ? parseL2(text) : null;
      } catch {
        value = null;
      }
    }
  }
  if (!value) {
    try {
      value = buildL2FromLookup(await readFileIndex(bucket));
    } catch {
      value = { version: 1, updatedAt: Date.now(), buckets: {}, favorites: {} };
    }
    try {
      etag = await writeCacheJson(bucket, L2_INDEX_KEY, value);
    } catch {
      etag = "";
    }
  }
  return { value, etag };
}

function refreshL2(bucket: FolderBucket, slot: DirectorySlot<L2Index>): Promise<L2Index> {
  slot.pending ??= loadL2Value(bucket, slot)
    .then(({ value, etag }) => {
      slot.snapshot = { expires: Date.now() + DIRECTORY_TTL_MS, etag, value };
      slot.retryAt = undefined;
      return value;
    })
    .finally(() => { slot.pending = undefined; });
  return slot.pending;
}

export async function readL2Index(
  bucket: FolderBucket,
  schedule?: BackgroundTask,
  revalidate = false,
): Promise<L2Index> {
  const memory = directoryMemory(bucket);
  const slot = memory.l2 ??= {};
  const now = Date.now();
  if (!revalidate && slot.snapshot && slot.snapshot.expires > now) return slot.snapshot.value;
  if (!revalidate && slot.snapshot && schedule) {
    if (!slot.retryAt || slot.retryAt <= now) {
      schedule(refreshL2(bucket, slot).catch(() => {
        slot.retryAt = Date.now() + DIRECTORY_TTL_MS;
      }));
    }
    return slot.snapshot.value;
  }
  try {
    return await refreshL2(bucket, slot);
  } catch (error) {
    if (slot.snapshot) return slot.snapshot.value;
    throw error;
  }
}

async function loadShardValue(
  bucket: FolderBucket,
  key: string,
  bucketName: string,
  parentId: string,
  slot: DirectorySlot<DirectoryShard>,
) {
  const previous = slot.snapshot;
  let object: FolderBody | null = null;
  let failed = false;
  try {
    object = await bucket.get(key, previous?.etag
      ? { onlyIf: { etagDoesNotMatch: previous.etag.replace(/^"|"$/g, "") } }
      : undefined);
  } catch {
    failed = true;
  }
  if (failed && previous) return { value: previous.value, etag: previous.etag };
  let etag = "";
  let value: DirectoryShard | null = null;
  if (object) {
    etag = quotedEtag(object);
    const unchanged = previous && etag && etag === previous.etag &&
      !object.body && !object.text && !object.arrayBuffer;
    if (unchanged) {
      value = previous.value;
    } else {
      try {
        const text = await readText(object);
        value = text ? parseShard(text, bucketName, parentId) : null;
      } catch {
        value = null;
      }
    }
  }
  if (!value) {
    try {
      value = buildShardFromLookup(await readFileIndex(bucket), bucketName, parentId, Date.now());
    } catch {
      value = {
        version: 1,
        updatedAt: Date.now(),
        bucketName,
        parentId,
        records: [],
        measures: {},
        favorites: {},
      };
    }
    try {
      etag = await writeCacheJson(bucket, key, value);
    } catch {
      etag = "";
    }
  }
  return { value, etag };
}

function refreshShard(
  bucket: FolderBucket,
  key: string,
  bucketName: string,
  parentId: string,
  slot: DirectorySlot<DirectoryShard>,
): Promise<DirectoryShard> {
  slot.pending ??= loadShardValue(bucket, key, bucketName, parentId, slot)
    .then(({ value, etag }) => {
      slot.snapshot = { expires: Date.now() + DIRECTORY_TTL_MS, etag, value };
      slot.retryAt = undefined;
      return value;
    })
    .finally(() => { slot.pending = undefined; });
  return slot.pending;
}

export async function readDirectoryShard(
  bucket: FolderBucket,
  bucketName: string,
  parentId: string,
  schedule?: BackgroundTask,
  revalidate = false,
): Promise<DirectoryShard> {
  const memory = directoryMemory(bucket);
  const key = directoryShardKey(bucketName, parentId);
  let slot = memory.shards.get(key);
  if (!slot) {
    slot = {};
    memory.shards.set(key, slot);
  }
  const now = Date.now();
  if (!revalidate && slot.snapshot && slot.snapshot.expires > now) return slot.snapshot.value;
  if (!revalidate && slot.snapshot && schedule) {
    if (!slot.retryAt || slot.retryAt <= now) {
      schedule(refreshShard(bucket, key, bucketName, parentId, slot).catch(() => {
        slot!.retryAt = Date.now() + DIRECTORY_TTL_MS;
      }));
    }
    return slot.snapshot.value;
  }
  try {
    return await refreshShard(bucket, key, bucketName, parentId, slot);
  } catch (error) {
    if (slot.snapshot) return slot.snapshot.value;
    throw error;
  }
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

type IndexDiff = { affected: Map<string, Set<string>>; favoritesChanged: boolean };

function diffIndex(before: FileIndex | null, after: FileIndex): IndexDiff {
  const affected = new Map<string, Set<string>>();
  const add = (bucketName: string, parentId: string) => {
    if (!bucketName || !parentId) return;
    let parents = affected.get(bucketName);
    if (!parents) {
      parents = new Set();
      affected.set(bucketName, parents);
    }
    parents.add(parentId);
  };
  const beforeMap = new Map((before?.records ?? []).map(record => [record.id, record]));
  const afterMap = new Map(after.records.map(record => [record.id, record]));
  const changed = new Set<string>();
  for (const [id, record] of afterMap) {
    const previous = beforeMap.get(id);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(record)) changed.add(id);
  }
  for (const id of beforeMap.keys()) {
    if (!afterMap.has(id)) changed.add(id);
  }
  for (const id of changed) {
    for (const record of [beforeMap.get(id), afterMap.get(id)]) {
      if (!record || !record.bucketName) continue;
      add(record.bucketName, record.parentId);
      let folderId = record.parentId;
      const seen = new Set<string>();
      while (folderId && !seen.has(folderId)) {
        seen.add(folderId);
        const folder = afterMap.get(folderId) ?? beforeMap.get(folderId);
        if (!folder) break;
        add(folder.bucketName || record.bucketName, folder.parentId);
        if (folder.parentId === "root") break;
        folderId = folder.parentId;
      }
    }
  }
  const favoritesChanged = JSON.stringify(before?.favorites ?? {}) !== JSON.stringify(after.favorites ?? {});
  return { affected, favoritesChanged };
}

export async function syncDirectoryIndexes(bucket: FolderBucket, index: FileIndex, diff: IndexDiff) {
  const memory = directoryMemory(bucket);
  const view = lookup(index);
  const l2 = buildL2FromLookup(view);
  const l2Etag = await writeCacheJson(bucket, L2_INDEX_KEY, l2);
  const l2Slot = memory.l2 ??= {};
  l2Slot.snapshot = { expires: Date.now() + DIRECTORY_TTL_MS, etag: l2Etag, value: l2 };
  l2Slot.retryAt = undefined;

  if (diff.favoritesChanged) {
    memory.shards.clear();
    try {
      await deletePrefix(bucket, DIRECTORY_SHARD_PREFIX);
    } catch {
      // Rebuilt lazily from the full index.
    }
  }

  for (const [bucketName, parentIds] of diff.affected) {
    for (const parentId of parentIds) {
      // Root and first-level directories are already served from L2.
      if (parentId === "root" || l2.buckets[bucketName]?.dirs[parentId]) continue;
      const shard = buildShardFromLookup(view, bucketName, parentId, index.updatedAt);
      const key = directoryShardKey(bucketName, parentId);
      const etag = await writeCacheJson(bucket, key, shard);
      const slot = memory.shards.get(key) ?? {};
      slot.snapshot = { expires: Date.now() + DIRECTORY_TTL_MS, etag, value: shard };
      slot.retryAt = undefined;
      memory.shards.set(key, slot);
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

export async function changeFileIndex(bucket: FolderBucket, change: (index: FileIndex) => void) {
  let committed: FileIndex | null = null;
  let diff: IndexDiff | null = null;
  await mutateJson<FileIndex>(bucket, FILE_INDEX_KEY, current => {
    const before = current?.value ? structuredClone(current.value) : null;
    const value: FileIndex = current?.value ?? { version: 1, updatedAt: 0, records: [], favorites: {} };
    change(value);
    value.updatedAt = Date.now();
    diff = diffIndex(before, value);
    committed = value;
    return { value, create: !current };
  });
  invalidateFileIndex(bucket);
  if (committed && diff) {
    try {
      await syncDirectoryIndexes(bucket, committed, diff);
    } catch {
      directoryCache.delete(bucket);
    }
  }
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
