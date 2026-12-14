import { getDriver, getStoredDriver } from "~~/server/storage/drivers";
import { sanitizeObjectPath } from "~~/server/utils/object-path";
import { assertStorageEnabled } from "~~/server/utils/storages";
import { storageRepository } from "~~/server/repositories/storage";
import { transferObject, type TransferMode } from "~~/server/utils/transfer";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const fromStorage = String(body?.fromStorageId || "primary");
  const toStorage = String(body?.toStorageId || "");
  const fromPath = sanitizeObjectPath(body?.fromPath);
  const toPath = sanitizeObjectPath(body?.toPath);
  const mode: TransferMode = body?.action === "move" ? "move" : "copy";
  if (!toStorage) throw createError({ status: 400, message: "Target storage required" });
  const srcRec = fromStorage === "primary" ? null : await storageRepository.get(fromStorage);
  const dstRec = toStorage === "primary" ? null : await storageRepository.get(toStorage);
  if (srcRec) assertStorageEnabled(srcRec);
  if (dstRec) assertStorageEnabled(dstRec);
  const src = fromStorage === "primary" ? getDriver("primary") : await getStoredDriver(fromStorage);
  const dst = toStorage === "primary" ? getDriver("primary") : await getStoredDriver(toStorage);
  return transferObject(src, dst, fromPath, toPath, mode);
});
