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

function conflict(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

function sameRecord(current: FileRecord | undefined | null, before: FileRecord) {
  return current && current.updatedAt === before.updatedAt && current.deletedAt === before.deletedAt &&
    current.path === before.path && current.parentId === before.parentId && current.etag === before.etag &&
    current.trashKey === before.trashKey && current.trashBatchId === before.trashBatchId &&
    current.trashEtag === before.trashEtag && current.trashVersion === before.trashVersion &&
    current.trashState === before.trashState;
}

function assertFreePath(rows: FileRecord[], record: FileRecord) {
  if (!record.deletedAt && rows.some(row => row.id !== record.id && !row.deletedAt &&
      !row.recoveredFromBody && row.bucketName === record.bucketName && row.path === record.path)) {
    conflict("Target path is already in use");
  }
}

export function assertLiveParent(byId: ReadonlyMap<string, FileRecord>, file: FileRecord, parentId: string) {
  const seen = new Set([file.id]);
  let id = parentId;
  while (id && id !== "root") {
    const parent = byId.get(id);
    if (seen.has(id) || !parent || parent.deletedAt || parent.type !== "folder" ||
        parent.bucketName !== file.bucketName || parent.userId !== file.userId) {
      conflict("Invalid destination parent chain");
    }
    seen.add(id);
    id = parent.parentId;
  }
}

function assertPlacement(rows: FileRecord[], record: FileRecord) {
  assertFreePath(rows, record);
  const byId = new Map(rows.map(row => [row.id, row]));
  assertLiveParent(byId, record, record.parentId);
  const parent = byId.get(record.parentId);
  if (parent && record.path.slice(0, record.path.lastIndexOf("/")) !== parent.path) {
    conflict("Destination parent moved concurrently");
  }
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
    await changeFileIndex(bucket, index => {
      if (!record.deletedAt) assertPlacement(index.records, record);
      putIndexRecord(index, record);
    });
    await publish?.();
    return record;
  },

  async update(record: FileRecord, previous?: FileRecord | null, strict = false): Promise<FileRecord> {
    const bucket = getBlobBinding();
    if (!bucket) {
      if (strict && previous && !sameRecord(await legacyFileRepository.get(record.id), previous)) conflict("File changed concurrently");
      return legacyFileRepository.update(record, previous);
    }
    const before = previous ?? await fileRepository.get(record.id);
    const next = { ...record, schemaVersion: SCHEMA_VERSION, updatedAt: Math.max(Date.now(), (before?.updatedAt ?? 0) + 1) };
    const publish = await stageFileMutation(next, before);
    let committed = next;
    await changeFileIndex(bucket, index => {
      const current = index.records.find(row => row.id === next.id);
      if (before && !current) throw Object.assign(new Error("File was removed concurrently"), { statusCode: 409 });
      const structural = before && (before.path !== next.path || before.parentId !== next.parentId ||
        before.deletedAt !== next.deletedAt || before.trashState !== next.trashState);
      if (before && (strict || structural) && !sameRecord(current, before)) conflict("File changed concurrently");
      if (current?.trashState && !strict) conflict("Trash operation pending");
      if (before && current) {
        const changes = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(before[key as keyof FileRecord])));
        committed = { ...current, ...changes, updatedAt: next.updatedAt };
      }
      if (!committed.deletedAt && (strict || structural)) assertPlacement(index.records, committed);
      putIndexRecord(index, committed);
    });
    await publish?.();
    return committed;
  },

  async relocate(entries: { before: FileRecord; next: FileRecord }[]) {
    const bucket = getBlobBinding();
    const updated = entries.map(({ before, next }) => ({
      before, next: { ...next, updatedAt: Math.max(Date.now(), before.updatedAt + 1) },
    }));
    if (!bucket) {
      for (const { before, next } of updated) await fileRepository.update(next, before, true);
      return;
    }
    const publish = await Promise.all(updated.map(({ before, next }) => stageFileMutation(next, before)));
    const movedIds = new Set(updated.map(({ before }) => before.id));
    const movedFolders = new Set(updated.filter(({ before }) => before.type === "folder").map(({ before }) => before.id));
    await changeFileIndex(bucket, index => {
      const byId = new Map(index.records.map(row => [row.id, row]));
      for (const { before } of updated) {
        if (!sameRecord(byId.get(before.id), before)) conflict("Move source changed");
      }
      if (index.records.some(row => !row.deletedAt && movedFolders.has(row.parentId) && !movedIds.has(row.id))) {
        conflict("Move source gained a child");
      }
      const root = updated[0].next;
      assertLiveParent(byId, root, root.parentId);
      for (const { next } of updated) byId.set(next.id, next);
      const rows = [...byId.values()];
      for (const { next } of updated) {
        assertPlacement(rows, next);
        putIndexRecord(index, next);
      }
    });
    for (const commit of publish) await commit?.();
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
        const ids = new Set(staged.map(({ before }) => before.id));
        const folders = new Set(staged.filter(({ before }) => before.type === "folder").map(({ before }) => before.id));
        if ((staged.length !== entries.length && folders.size) ||
            index.records.some(row => !row.deletedAt && folders.has(row.parentId) && !ids.has(row.id))) {
          conflict("Trash folder contents changed");
        }
        const byId = new Map(index.records.map(row => [row.id, row]));
        committed = staged.map(({ before, next }) => {
          const current = byId.get(next.id);
          if (!current || !sameRecord(current, before)) {
            throw Object.assign(new Error("File changed before trash commit"), { statusCode: 409 });
          }
          const trashed = { ...current, deletedAt: next.deletedAt, updatedAt: next.updatedAt,
            trashKey: next.trashKey, trashReason: next.trashReason, trashBatchId: next.trashBatchId,
            trashEtag: next.trashEtag, trashVersion: next.trashVersion };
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

  async claimTrash(files: FileRecord[], state: "purging" | "restoring"): Promise<FileRecord[]> {
    const claimed = files.map(file => ({ ...file, trashState: state }));
    const assertClaimable = (current: FileRecord | undefined | null, file: FileRecord) => {
      if (!current?.deletedAt || !sameRecord(current, file) ||
          (current.trashState && !(state === "purging" && current.trashState === state))) {
        conflict("Trash entry changed or is already in use");
      }
    };
    const bucket = getBlobBinding();
    if (!bucket) {
      for (const file of files) assertClaimable(await legacyFileRepository.get(file.id), file);
      return files;
    }
    await changeFileIndex(bucket, index => {
      const byId = new Map(index.records.map(row => [row.id, row]));
      for (const file of files) assertClaimable(byId.get(file.id), file);
      for (const file of claimed) byId.set(file.id, file);
      index.records = [...byId.values()];
    });
    return claimed;
  },

  async purge(record: FileRecord): Promise<void> {
    await fileRepository.purgeMany([record]);
  },

  async purgeMany(victims: FileRecord[], claimedOnly = false): Promise<void> {
    const bucket = getBlobBinding();
    if (!bucket) {
      for (const file of victims) {
        const current = await legacyFileRepository.get(file.id);
        if (!claimedOnly || sameRecord(current, file)) {
          await legacyFileRepository.purge(file);
        }
      }
      return;
    }
    if (!victims.length) return;
    const expected = new Map(victims.map(file => [file.id, file]));
    await changeFileIndex(bucket, index => {
      const ids = new Set(index.records.filter(file => {
        const victim = expected.get(file.id);
        return victim && (!claimedOnly || (file.trashState === "purging" && sameRecord(file, victim)));
      }).map(file => file.id));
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
