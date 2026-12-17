import { storageRepository } from "~~/server/repositories/storage";
import { getStoredDriver } from "~~/server/storage/drivers";
import { toPublicStorage } from "~~/server/utils/storages";

export default defineEventHandler(async (event) => {
  const { id } = getRouterParams(event);
  const rec = await storageRepository.get(id);
  if (!rec) throw createError({ status: 404, message: "Storage not found" });
  const driver = await getStoredDriver(id);
  const result = await driver.test();
  if (id === "primary") return { ...result, storage: toPublicStorage(rec) };
  const quota = result.ok && driver.quota ? await driver.quota().catch(() => null) : null;
  // The OAuth driver test or quota request may have rotated the stored token.
  const current = (driver.type === "onedrive" || driver.type === "gdrive") ? await storageRepository.get(id) : rec;
  if (!current) throw createError({ status: 404, message: "Storage not found" });
  const next = await storageRepository.update(
    {
      ...current,
      status: result.ok ? "ok" : "error",
      lastCheckedAt: Date.now(),
      usedBytes: quota?.usedBytes ?? result.usedBytes ?? current.usedBytes,
      totalBytes: quota?.totalBytes ?? current.totalBytes,
      lastError: result.ok ? undefined : result.message,
    },
    current
  );
  return { ...result, storage: toPublicStorage(next, quota && { ...quota, totalBytes: next.totalBytes }) };
});
