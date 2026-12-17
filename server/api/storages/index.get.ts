import { storageRepository } from "~~/server/repositories/storage";
import { refreshStorageQuota } from "~~/server/utils/storage-quota";
import { toPublicStorage } from "~~/server/utils/storages";

export default defineEventHandler(async () => {
  const rows = await storageRepository.list();
  return Promise.all(rows.map(async (row) => toPublicStorage(row, await refreshStorageQuota(row))));
});
