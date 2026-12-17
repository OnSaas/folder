import { keys } from "../storage/keys";
import { addToList, getList, removeFromList } from "../storage/kv";
import { changeFileIndex, readFileIndex } from "../storage/file-index";
import { getBlobBinding } from "../sync/runtime";
import type { BackgroundTask } from "../utils/background";

export const favoriteRepository = {
  async list(userId: string, schedule?: BackgroundTask): Promise<string[]> {
    const bucket = getBlobBinding();
    if (!bucket) return getList(keys.favorites(userId));
    const favorites = (await readFileIndex(bucket, false, schedule)).document?.favorites ?? {};
    const ids = favorites[userId];
    return ids ? [...ids] : [];
  },

  async has(userId: string, fileId: string): Promise<boolean> {
    return (await favoriteRepository.list(userId)).includes(fileId);
  },

  async add(userId: string, fileId: string): Promise<void> {
    const bucket = getBlobBinding();
    if (!bucket) return addToList(keys.favorites(userId), fileId);
    await changeFileIndex(bucket, index => {
      const ids = index.favorites[userId] ?? [];
      index.favorites = { ...index.favorites, [userId]: [...new Set([...ids, fileId])] };
    });
  },

  async remove(userId: string, fileId: string): Promise<void> {
    const bucket = getBlobBinding();
    if (!bucket) return removeFromList(keys.favorites(userId), fileId);
    await changeFileIndex(bucket, index => {
      const ids = index.favorites[userId];
      if (ids) index.favorites[userId] = ids.filter(id => id !== fileId);
    });
  },
};
