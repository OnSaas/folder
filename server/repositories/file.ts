import type { BackgroundTask } from "../utils/background";
import { stageFileMutation } from "../utils/file-event-outbox";
import { SCHEMA_VERSION, type FileRecord } from "../storage/types";
import { changeFileIndex, indexKey, putIndexRecord, readFileIndex } from "../storage/file-index";
import { getBlobBinding } from "../sync/runtime";
import { legacyFileRepository } from "./file-kv";

function records(rows: FileRecord[] | undefined): FileRecord[] {
  return structuredClone(rows ?? []);
}

function selectRecords<T>(rows: FileRecord[], select: (file: Readonly<FileRecord>) => T | undefined, limit: number) {
  const found: T[] = [];
  for (const file of rows) {
    const value = select(file);
    if (value === undefined) continue;
    found.push(value);
    if (found.length === limit) break;
  }
  return found;
}

export const fileRepository = {
  async get(id: string, schedule?: BackgroundTask): Promise<FileRecord | null> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.get(id);
    return structuredClone((await readFileIndex(bucket, false, schedule)).byId.get(id) ?? null);
  },

  async getByPath(bucketName: string, path: string, schedule?: BackgroundTask): Promise<FileRecord | null> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.getByPath(bucketName, path);
    return structuredClone((await readFileIndex(bucket, false, schedule)).byPath.get(indexKey(bucketName, path)) ?? null);
  },

  async create(data: Omit<FileRecord, "schemaVersion">): Promise<FileRecord> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.create(data);
    const record = { ...data, schemaVersion: SCHEMA_VERSION };
    const publish = await stageFileMutation(record);
    await changeFileIndex(bucket, index => putIndexRecord(index, record));
    await publish?.();
    return record;
  },

  async update(record: FileRecord, previous?: FileRecord | null): Promise<FileRecord> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.update(record, previous);
    const before = previous ?? await fileRepository.get(record.id);
    const next = { ...record, schemaVersion: SCHEMA_VERSION, updatedAt: Date.now() };
    const publish = await stageFileMutation(next, before);
    let committed = next;
    await changeFileIndex(bucket, index => {
      const current = index.records.find(row => row.id === next.id);
      if (before && !current) throw Object.assign(new Error("File was removed concurrently"), { statusCode: 409 });
      if (before && current) {
        const changes = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(before[key as keyof FileRecord])));
        committed = { ...current, ...changes, updatedAt: next.updatedAt };
      }
      putIndexRecord(index, committed);
    });
    await publish?.();
    return committed;
  },

  async markTrashed(entries: { before: FileRecord; next: FileRecord }[]) {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.markTrashed(entries);
    if (!entries.length) return { committed: [], failed: [] };
    const failed: { file: FileRecord; error: unknown }[] = [];
    const staged: { before: FileRecord; next: FileRecord; publish?: () => Promise<void> }[] = [];
    for (const entry of entries) {
      try {
        staged.push({ ...entry, publish: await stageFileMutation(entry.next, entry.before) });
      } catch (error) {
        failed.push({ file: entry.before, error });
      }
    }
    if (!staged.length) return { committed: [], failed };
    let committed: FileRecord[] = [];
    try {
      await changeFileIndex(bucket, index => {
        const byId = new Map(index.records.map(row => [row.id, row]));
        committed = staged.map(({ before, next }) => {
          const current = byId.get(next.id);
          if (!current || current.path !== before.path || current.deletedAt !== before.deletedAt) {
            throw Object.assign(new Error("File changed before trash commit"), { statusCode: 409 });
          }
          const trashed = { ...current, deletedAt: next.deletedAt, updatedAt: next.updatedAt,
            trashKey: next.trashKey, trashReason: next.trashReason };
          byId.set(next.id, trashed);
          return trashed;
        });
        index.records = [...byId.values()];
      });
    } catch (error) {
      return { committed: [], failed: [...failed, ...staged.map(({ before }) => ({ file: before, error }))] };
    }
    for (const entry of staged) await entry.publish?.();
    return { committed, failed };
  },

  async listChildren(bucketName: string, parentId: string, schedule?: BackgroundTask): Promise<FileRecord[]> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.listChildren(bucketName, parentId);
    return records((await readFileIndex(bucket, false, schedule)).children.get(indexKey(bucketName, parentId)));
  },

  async selectChildren<T>(bucketName: string, parentId: string, select: (file: Readonly<FileRecord>) => T | undefined, limit: number, schedule?: BackgroundTask) {
    const bucket = getBlobBinding();
    const rows = bucket
      ? (await readFileIndex(bucket, false, schedule)).children.get(indexKey(bucketName, parentId)) ?? []
      : await legacyFileRepository.listChildren(bucketName, parentId);
    return selectRecords(rows, select, limit);
  },

  async listByUser(userId: string, schedule?: BackgroundTask): Promise<FileRecord[]> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.listByUser(userId);
    return records((await readFileIndex(bucket, false, schedule)).byUser.get(userId));
  },

  async selectByUser<T>(userId: string, select: (file: Readonly<FileRecord>) => T | undefined, limit = Infinity, schedule?: BackgroundTask) {
    const bucket = getBlobBinding();
    const rows = bucket
      ? (await readFileIndex(bucket, false, schedule)).byUser.get(userId) ?? []
      : await legacyFileRepository.listByUser(userId);
    return selectRecords(rows, select, limit);
  },

  async listTrash(userId: string, schedule?: BackgroundTask): Promise<FileRecord[]> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.listTrash(userId);
    return records((await readFileIndex(bucket, false, schedule)).trash.get(userId));
  },

  async getMany(ids: string[], schedule?: BackgroundTask): Promise<FileRecord[]> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.getMany(ids);
    const { byId } = await readFileIndex(bucket, false, schedule);
    return records(ids.flatMap(id => {
      const file = byId.get(id);
      return file ? [file] : [];
    }));
  },

  async purge(record: FileRecord): Promise<void> {
    await fileRepository.purgeMany([record]);
  },

  async purgeMany(victims: FileRecord[]): Promise<void> {
    const bucket = getBlobBinding();
    if (!bucket) {
      for (const file of victims) await legacyFileRepository.purge(file);
      return;
    }
    if (!victims.length) return;
    const ids = new Set(victims.map(file => file.id));
    await changeFileIndex(bucket, index => {
      index.records = index.records.filter(file => !ids.has(file.id));
      for (const user of new Set(victims.map(file => file.userId))) {
        const favorites = index.favorites[user];
        if (favorites) index.favorites[user] = favorites.filter(id => !ids.has(id));
      }
    });
  },

  async listRecursiveIds(bucketName: string, ids: string[]): Promise<string[]> {
    const bucket = getBlobBinding();
    if (!bucket) return legacyFileRepository.listRecursiveIds(bucketName, ids);
    const { byId, children } = await readFileIndex(bucket);
    const seen = new Set<string>();
    const walk = (current: string[]) => {
      const folders: string[] = [];
      for (const id of current) {
        const file = byId.get(id);
        if (!file || file.bucketName !== bucketName || seen.has(id)) continue;
        seen.add(id);
        if (file.type === "folder") folders.push(id);
      }
      for (const id of folders) walk((children.get(indexKey(bucketName, id)) ?? []).map(file => file.id));
    };
    walk(ids);
    return [...seen];
  },
};
