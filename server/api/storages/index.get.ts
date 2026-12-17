import { storageRepository } from "~~/server/repositories/storage";
import { backgroundTask } from "~~/server/utils/background";
import { refreshStorageQuota } from "~~/server/utils/storage-quota";
import { toPublicStorage } from "~~/server/utils/storages";

export default defineEventHandler(async (event) => {
  const rows = await storageRepository.list();
  const schedule = backgroundTask(event);
  return rows.map(row => toPublicStorage(row, refreshStorageQuota(row, schedule)));
});
