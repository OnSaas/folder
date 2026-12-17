import { stageFileMutation } from "../utils/file-event-outbox";
import { isHiddenUserPath } from "../utils/state-folder";
import { SCHEMA_VERSION, type FileRecord } from "../storage/types";
import { keys } from "../storage/keys";
import {
  addToList,
  delKey,
  getJson,
  getList,
  removeFromList,
  setJson,
} from "../storage/kv";

export const legacyFileRepository = {
  async get(id: string): Promise<FileRecord | null> {
    const file = await getJson<FileRecord & { visibility?: string; sharedCount?: number }>(
      keys.file(id)
    );
    if (!file) return null;
    // Drop retired fields on read so normal read-modify-write updates strip them from KV.
    delete file.visibility;
    delete file.sharedCount;
    return file;
  },

  async getByPath(bucketName: string, path: string): Promise<FileRecord | null> {
    const id = await getJson<string>(keys.path(bucketName, path));
    if (!id) return null;
    const file = await legacyFileRepository.get(id);
    if (!file || file.deletedAt) return null;
    return file;
  },

  async create(data: Omit<FileRecord, "schemaVersion">): Promise<FileRecord> {
    const record: FileRecord = { ...data, schemaVersion: SCHEMA_VERSION };
    const publish = await stageFileMutation(record);
    await setJson(keys.file(record.id), record);
    await addToList(keys.userFiles(record.userId), record.id);
    if (record.deletedAt) {
      await addToList(keys.trash(record.userId), record.id);
    } else {
      await setJson(keys.path(record.bucketName, record.path), record.id);
      await addToList(
        keys.children(record.bucketName, record.parentId),
        record.id
      );
      if (record.parentId === "root") {
        await addToList(keys.userRoot(record.userId), record.id);
      }
    }
    await publish?.();
    return record;
  },

  async update(record: FileRecord, previous?: FileRecord | null): Promise<FileRecord> {
    const before = previous ?? (await legacyFileRepository.get(record.id));
    const next: FileRecord = {
      ...record,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: Date.now(),
    };
    const publish = await stageFileMutation(next, before);
    await setJson(keys.file(next.id), next);

    if (before) {
      if (!before.deletedAt && before.path !== next.path) {
        await delKey(keys.path(before.bucketName, before.path));
      }
      if (
        !before.deletedAt &&
        (before.parentId !== next.parentId || before.deletedAt !== next.deletedAt)
      ) {
        await removeFromList(
          keys.children(before.bucketName, before.parentId),
          before.id
        );
        if (before.parentId === "root") {
          await removeFromList(keys.userRoot(before.userId), before.id);
        }
      }
    }

    if (next.deletedAt) {
      const pathKey = keys.path(next.bucketName, next.path);
      if (await getJson(pathKey) === next.id) await delKey(pathKey);
      await removeFromList(
        keys.children(next.bucketName, next.parentId),
        next.id
      );
      if (next.parentId === "root") {
        await removeFromList(keys.userRoot(next.userId), next.id);
      }
      await addToList(keys.trash(next.userId), next.id);
    } else {
      await setJson(keys.path(next.bucketName, next.path), next.id);
      await addToList(keys.children(next.bucketName, next.parentId), next.id);
      if (next.parentId === "root") {
        await addToList(keys.userRoot(next.userId), next.id);
      }
      await removeFromList(keys.trash(next.userId), next.id);
    }
    await publish?.();
    return next;
  },

  async markTrashed(entries: { before: FileRecord; next: FileRecord }[]) {
    const trashByUser = new Map<string, string[]>();
    for (const { next } of entries) {
      const ids = trashByUser.get(next.userId) ?? [];
      ids.push(next.id);
      trashByUser.set(next.userId, ids);
    }
    const indexFailures = new Map<string, unknown>();
    // Publish restore lookup before committing tombstones. Readers filter live
    // records if a later record write fails or a batch is interrupted.
    for (const [userId, ids] of trashByUser) {
      try {
        const key = keys.trash(userId);
        await setJson(key, [...new Set([...(await getList(key)), ...ids])]);
      } catch (error) {
        indexFailures.set(userId, error);
      }
    }

    const removals = new Map<string, Set<string>>();
    const remove = (key: string, id: string) => {
      if (!removals.has(key)) removals.set(key, new Set());
      removals.get(key)!.add(id);
    };
    const committed: FileRecord[] = [];
    const failed: { file: FileRecord; error: unknown }[] = [];
    for (const { before, next } of entries) {
      try {
        if (indexFailures.has(next.userId)) throw indexFailures.get(next.userId);
        const publish = await stageFileMutation(next, before);
        await setJson(keys.file(next.id), next);
        committed.push(next);
        remove(keys.children(next.bucketName, next.parentId), next.id);
        if (next.parentId === "root") remove(keys.userRoot(next.userId), next.id);
        try {
          const key = keys.path(next.bucketName, next.path);
          if (await getJson(key) === next.id) await delKey(key);
          await publish?.();
        } catch (error) {
          console.error("Trash path cleanup or activity publication failed", { id: next.id, error });
        }
      } catch (error) {
        failed.push({ file: before, error });
      }
    }
    for (const [key, ids] of removals) {
      try {
        const next = (await getList(key)).filter(id => !ids.has(id));
        if (next.length) await setJson(key, next);
        else await delKey(key);
      } catch (error) {
        console.error("Trash child index cleanup failed", { key, error });
      }
    }
    return { committed, failed };
  },

  async listChildren(bucketName: string, parentId: string): Promise<FileRecord[]> {
    const ids = await getList(keys.children(bucketName, parentId));
    return (await legacyFileRepository.getMany(ids)).filter(file =>
      !file.deletedAt &&
      (!file.bucketName || file.bucketName === bucketName) &&
      (!file.parentId || file.parentId === parentId) &&
      !isHiddenUserPath(file.bucketName || bucketName, file.path));
  },

  async listByUser(userId: string): Promise<FileRecord[]> {
    const ids = await getList(keys.userFiles(userId));
    return (await legacyFileRepository.getMany(ids)).filter(file => !isHiddenUserPath(file.bucketName, file.path));
  },

  async listTrash(userId: string): Promise<FileRecord[]> {
    const ids = await getList(keys.trash(userId));
    return (await legacyFileRepository.getMany(ids)).filter(file =>
      file.deletedAt && file.userId === userId && !isHiddenUserPath(file.bucketName, file.path));
  },

  async getMany(ids: string[]): Promise<FileRecord[]> {
    const rows = await Promise.all(ids.map((id) => legacyFileRepository.get(id)));
    return rows.filter((row): row is FileRecord => !!row);
  },

  async purge(record: FileRecord): Promise<void> {
    const pathOwner = await getJson<string>(keys.path(record.bucketName, record.path));
    if (pathOwner === record.id) await delKey(keys.path(record.bucketName, record.path));
    await delKey(keys.file(record.id));
    await removeFromList(keys.trash(record.userId), record.id);
    await removeFromList(keys.userFiles(record.userId), record.id);
    await removeFromList(keys.userRoot(record.userId), record.id);
    await removeFromList(keys.children(record.bucketName, record.parentId), record.id);
    if (record.type === "folder") await delKey(keys.children(record.bucketName, record.id));
  },

  async listRecursiveIds(bucketName: string, ids: string[]): Promise<string[]> {
    const all: string[] = [];
    const seen = new Set<string>();
    const walk = async (current: string[]) => {
      const records = await legacyFileRepository.getMany(current);
      const folderIds: string[] = [];
      for (const item of records) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        all.push(item.id);
        if (item.type === "folder") folderIds.push(item.id);
      }
      for (const folderId of folderIds) {
        const childIds = await getList(keys.children(bucketName, folderId));
        if (childIds.length) await walk(childIds);
      }
    };
    await walk(ids);
    return all;
  },
};
