import { mutateJson, quotedEtag, readJson, readText, type FolderBucket } from "../sync/r2-bucket";
import type { FileRecord } from "./types";
import { isHiddenUserPath } from "../utils/state-folder";

export const FILE_INDEX_KEY = ".folder/index.json";
export const FILE_INDEX_TTL_MS = 5_000;

export type FileIndex = {
  version: 1;
  updatedAt: number;
  records: FileRecord[];
  favorites: Record<string, string[]>;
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
type Snapshot = { expires: number; etag: string; lookup: Lookup };
const cache = new WeakMap<FolderBucket, { snapshot?: Snapshot }>();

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

export async function readFileIndex(bucket: FolderBucket, fresh = false) {
  if (fresh) return lookup((await readJson<FileIndex>(bucket, FILE_INDEX_KEY))?.value ?? null);
  let entry = cache.get(bucket);
  if (!entry) {
    entry = {};
    cache.set(bucket, entry);
  }
  const previous = entry.snapshot;
  const now = Date.now();
  if (previous && previous.expires > now) return previous.lookup;
  // R2 returns metadata without a body when the conditional GET matches.
  const object = await bucket.get(FILE_INDEX_KEY, previous?.etag
    ? { onlyIf: { etagDoesNotMatch: previous.etag.replace(/^"|"$/g, "") } }
    : undefined);
  const etag = quotedEtag(object);
  const unchanged = object && etag && etag === previous?.etag &&
    !object.body && !object.text && !object.arrayBuffer;
  const text = object && !unchanged ? await readText(object) : "";
  const result = unchanged ? previous.lookup : lookup(text ? JSON.parse(text) as FileIndex : null);
  if (cache.get(bucket) === entry && entry.snapshot === previous) {
    entry.snapshot = { expires: now + FILE_INDEX_TTL_MS, etag, lookup: result };
  }
  return result;
}

export function invalidateFileIndex(bucket: FolderBucket) {
  cache.delete(bucket);
}

export async function changeFileIndex(bucket: FolderBucket, change: (index: FileIndex) => void) {
  await mutateJson<FileIndex>(bucket, FILE_INDEX_KEY, current => {
    const value: FileIndex = current?.value ?? { version: 1, updatedAt: 0, records: [], favorites: {} };
    change(value);
    value.updatedAt = Date.now();
    return { value, create: !current };
  });
  invalidateFileIndex(bucket);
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
