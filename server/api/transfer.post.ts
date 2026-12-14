import { getStoredDriver, trashObjectKey } from "~~/server/storage/drivers";
import { sanitizeObjectPath } from "~~/server/utils/object-path";
import { assertStorageEnabled } from "~~/server/utils/storages";
import { storageRepository } from "~~/server/repositories/storage";
import { fileRepository } from "~~/server/repositories/file";
import { transferObject } from "~~/server/utils/transfer";
import { ensureOwnerAndBucket } from "~~/server/utils/owner";
import { toObjectPath } from "~~/server/utils/namespace";
import { ensurePath, insertUpdateFile } from "~~/server/utils/db";
import { recordFileEvent } from "~~/server/utils/file-events";
import { executeImmediateTransfer, immediateJournal } from "~~/server/utils/immediate-transfer";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const fromStorage = String(body?.fromStorageId || "primary");
  const toStorage = String(body?.toStorageId || "");
  const fromPath = sanitizeObjectPath(body?.fromPath);
  const toPath = sanitizeObjectPath(body?.toPath);
  const move = body?.action === "move";
  if (!fromPath || !toPath || !toStorage || fromStorage === toStorage) {
    throw createError({ status: 400, message: "Choose two different storages and a file path for each" });
  }
  if ([fromPath, toPath].some(path => path === ".trash" || path.startsWith(".trash/"))) {
    throw createError({ status: 400, message: "This path is reserved" });
  }
  const mode = move ? "move" : "copy";
  const result = await executeImmediateTransfer(
    immediateJournal(), { mode, sourcePath: fromPath, targetPath: toPath },
    async (transferId, copied) => {
      const [srcRec, dstRec] = await Promise.all([
        storageRepository.get(fromStorage), storageRepository.get(toStorage),
      ]);
      if (!srcRec || !dstRec) throw createError({ status: 404, message: "Storage not found" });
      assertStorageEnabled(srcRec);
      assertStorageEnabled(dstRec);
      if (dstRec.readOnly || (move && srcRec.readOnly)) {
        throw createError({ status: 403, message: "Storage is read-only" });
      }

      const { bucket, user } = await ensureOwnerAndBucket();
      const fromPrimary = fromStorage === "primary";
      const toPrimary = toStorage === "primary";
      const sourceKey = fromPrimary ? toObjectPath(bucket.name, fromPath) : fromPath;
      const targetKey = toPrimary ? toObjectPath(bucket.name, toPath) : toPath;
      const [src, dst] = await Promise.all([getStoredDriver(fromStorage), getStoredDriver(toStorage)]);
      const sourceFile = fromPrimary ? await fileRepository.getByPath(bucket.name, sourceKey) : null;
      if (fromPrimary && (!sourceFile || sourceFile.userId !== user.id || sourceFile.deletedAt || sourceFile.type === "folder")) {
        throw createError({ status: 404, message: "Source file not found" });
      }
      if ((await src.head(sourceKey))?.isDir) throw createError({ status: 400, message: "Choose a file" });
      if (await dst.head(targetKey) || (toPrimary && await fileRepository.getByPath(bucket.name, targetKey))) {
        throw createError({ status: 409, message: "A file or folder already exists at the target path" });
      }

      const parent = toPrimary ? await ensurePath(bucket.name, targetKey, user.id, true) : null;
      const result = await transferObject(src, dst, sourceKey, targetKey, "copy");
      await copied(result.bytes);
      if (parent) {
        const target = await dst.head(targetKey);
        const saved = await insertUpdateFile(bucket.name, parent.id, {
          fullPath: targetKey, contentType: target?.contentType || "application/octet-stream",
          size: result.bytes, userId: user.id,
        });
        await recordActivity({
          op: "copy", source: "web:transfer", bucketName: bucket.name, path: targetKey,
          fileId: saved.id, userId: user.id, version: transferId,
        });
      } else {
        await recordActivity({
          op: "copy", source: "transfer", bucketName: bucket.name, path: toPath,
          storageName: dstRec.name, userId: user.id, version: transferId, activityOnly: true,
        });
      }

      return {
        result,
        removeSource: move ? async () => {
          if (sourceFile) {
            const deletedAt = Date.now();
            const trashKey = trashObjectKey(sourceKey, deletedAt);
            await transferObject(src, src, sourceKey, trashKey);
            const trashed = { ...sourceFile, deletedAt, trashKey };
            try {
              await fileRepository.update(trashed, sourceFile);
              await src.delete(sourceKey);
            } catch (error) {
              // Restore the original path if the driver applied deletion before reporting an error.
              if (!await src.head(sourceKey)) await transferObject(src, src, trashKey, sourceKey);
              await fileRepository.update(sourceFile, trashed);
              throw error;
            }
            await recordActivity({
              op: "delete", source: "web:transfer", bucketName: bucket.name, path: sourceKey,
              fileId: sourceFile.id, userId: user.id, version: transferId,
            });
          } else {
            try {
              await src.delete(sourceKey);
            } catch (error) {
              if (!await src.head(sourceKey)) await transferObject(dst, src, targetKey, sourceKey);
              throw error;
            }
            await recordActivity({
              op: "move", source: "transfer", bucketName: bucket.name, path: toPath,
              storageName: dstRec.name, userId: user.id, version: transferId, activityOnly: true,
            });
          }
        } : undefined,
      };
    }
  );

  if (result.cancelled) throw createError({ status: 409, message: "Transfer cancelled" });
  return result;
});

async function recordActivity(input: Parameters<typeof recordFileEvent>[0]) {
  try {
    await recordFileEvent(input);
  } catch (error) {
    console.error("Could not record transfer activity", input.version, error);
  }
}
