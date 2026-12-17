import { getStoredDriver } from "~~/server/storage/drivers";
import { sanitizeObjectPath } from "~~/server/utils/object-path";
import { assertStorageEnabled } from "~~/server/utils/storages";
import { storageRepository } from "~~/server/repositories/storage";
import { fileRepository } from "~~/server/repositories/file";
import { SOURCE_RETAINED, transferObject } from "~~/server/utils/transfer";
import { ensureOwnerAndBucket } from "~~/server/utils/owner";
import { toObjectPath } from "~~/server/utils/namespace";
import { prepareSystemWrite } from "~~/server/services/files";
import { recordFileEvent } from "~~/server/utils/file-events";
import { executeImmediateTransfer, immediateJournal } from "~~/server/utils/immediate-transfer";
import { invalidateList } from "~~/server/utils/mounts";
import {
  collectPrimaryFolder,
  collectRemoteFolder,
  copyFolderEntries,
  removePrimaryTree,
  removeRemoteTree,
} from "~~/server/utils/cross-storage";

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
    async (transferId, copiedBytes) => {
      const [srcRec, dstRec] = await Promise.all([
        storageRepository.get(fromStorage), storageRepository.get(toStorage),
      ]);
      if (!srcRec || !dstRec) throw createError({ status: 404, message: "Storage not found" });
      assertStorageEnabled(srcRec);
      assertStorageEnabled(dstRec);
      if (dstRec.readOnly) {
        throw createError({ status: 403, message: "Storage is read-only" });
      }

      const { bucket, user } = await ensureOwnerAndBucket();
      const fromPrimary = fromStorage === "primary";
      const toPrimary = toStorage === "primary";
      const sourceKey = fromPrimary ? toObjectPath(bucket.name, fromPath) : fromPath;
      const targetKey = toPrimary ? toObjectPath(bucket.name, toPath) : toPath;
      const [src, dst] = await Promise.all([getStoredDriver(fromStorage), getStoredDriver(toStorage)]);
      const sourceFile = fromPrimary ? await fileRepository.getByPath(bucket.name, sourceKey) : null;
      const primaryFolder = Boolean(
        fromPrimary && sourceFile && sourceFile.userId === user.id && !sourceFile.deletedAt && sourceFile.type === "folder"
      );
      const remoteHead = fromPrimary
        ? null
        : (await src.head(sourceKey)) || (await src.head(`${sourceKey}/`));
      const remoteFolder = Boolean(remoteHead?.isDir);
      if (primaryFolder || remoteFolder) {
        const collected = primaryFolder
          ? await collectPrimaryFolder(bucket.name, sourceKey, user.id)
          : { folderId: "", entries: await collectRemoteFolder(src, sourceKey) };
        if (!collected) throw createError({ status: 404, message: "Source file not found" });
        const copied = await copyFolderEntries({
          src, dst, entries: collected.entries, targetKey,
          toPrimary: toPrimary ? { bucketName: bucket.name, userId: user.id, transferId } : undefined,
        });
        await copiedBytes(copied.bytes, collected.entries.length || 1);
        return {
          result: {
            ok: true as const,
            mode,
            bytes: copied.bytes,
            verified: true,
            sourceDeleted: false,
          },
          removeSource: move
            ? async () => {
                if (primaryFolder && collected.folderId) await removePrimaryTree(bucket.name, collected.folderId);
                else await removeRemoteTree(src, sourceKey, collected.entries);
              }
            : undefined,
        };
      }
      if (fromPrimary && (!sourceFile || sourceFile.userId !== user.id || sourceFile.deletedAt || sourceFile.type === "folder")) {
        throw createError({ status: 404, message: "Source file not found" });
      }
      if ((await src.head(sourceKey))?.isDir) throw createError({ status: 400, message: "Choose a file" });
      if (await dst.head(targetKey) || (toPrimary && await fileRepository.getByPath(bucket.name, targetKey))) {
        throw createError({ status: 409, message: "A file or folder already exists at the target path" });
      }

      const commit = toPrimary ? await prepareSystemWrite({ bucketName: bucket.name, path: targetKey, userId: user.id, id: transferId, source: "web:transfer", createOnly: true }) : null;
      const result = await transferObject(src, dst, sourceKey, targetKey, "copy", commit ?? undefined);
      if (!commit) {
        await recordActivity({
          op: "copy", source: "transfer", bucketName: bucket.name, path: toPath,
          storageName: dstRec.name, userId: user.id, version: transferId, activityOnly: true,
        });
      }
      await copiedBytes(result.bytes);
      return { result: { ...result, warning: move ? SOURCE_RETAINED : undefined } };
    },
    event,
  );
  if (!result.cancelled) {
    if (fromStorage !== "primary") {
      const srcRec = await storageRepository.get(fromStorage);
      if (srcRec && srcRec.id !== "primary") await invalidateList(srcRec, fromPath);
    }
    if (toStorage !== "primary") {
      const dstRec = await storageRepository.get(toStorage);
      if (dstRec && dstRec.id !== "primary") await invalidateList(dstRec, toPath);
    }
  }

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
