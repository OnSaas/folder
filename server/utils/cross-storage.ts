import { joinKey } from "../storage/drivers/http";
import type { StorageDriver } from "../storage/drivers/types";
import { fileRepository } from "../repositories/file";
import { prepareSystemWrite } from "../services/files";
import { deleteFiles, ensurePath } from "./db";
import { transferObject } from "./transfer";

export const CROSS_TRANSFER_MAX_FILES = 100;

export type TransferEntry = {
  sourcePath: string;
  rel: string;
  size: number;
  contentType?: string;
};

function httpError(status: number, message: string): Error {
  if (typeof createError === "function") return createError({ status, message });
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = status;
  return err;
}

function basePath(path: string) {
  return path.replace(/\/+$/, "");
}

export async function collectPrimaryFolder(
  bucketName: string,
  folderPath: string,
  userId: string
) {
  const folder = await fileRepository.getByPath(bucketName, folderPath);
  if (!folder || folder.type !== "folder" || folder.deletedAt || folder.userId !== userId) return null;
  const ids = await fileRepository.listRecursiveIds(bucketName, [folder.id]);
  const records = await fileRepository.getMany(ids);
  const prefix = `${basePath(folder.path)}/`;
  const entries: TransferEntry[] = records
    .filter((record) => record.id !== folder.id && !record.deletedAt && record.type !== "folder")
    .map((record) => ({
      sourcePath: record.path,
      rel: record.path.startsWith(prefix) ? record.path.slice(prefix.length) : record.name,
      size: record.size,
      contentType: record.contentType,
    }));
  return { folderId: folder.id, entries };
}

export async function collectRemoteFolder(driver: StorageDriver, root: string): Promise<TransferEntry[]> {
  if (!driver.list) throw httpError(400, "Driver cannot list");
  const base = basePath(root);
  const seenDirs = new Set<string>();
  const files = new Map<string, TransferEntry>();

  async function walk(dir: string) {
    const norm = basePath(dir);
    if (seenDirs.has(norm)) return;
    seenDirs.add(norm);
    let cursor: string | undefined;
    let guard = 0;
    do {
      const page = await driver.list!(norm, { cursor, limit: 200 });
      for (const item of page.items) {
        const path = basePath(item.path);
        if (!path.startsWith(`${norm}/`)) continue;
        if (item.isDir) {
          const rest = path.slice(norm.length + 1);
          if (rest && !rest.includes("/")) await walk(path);
          continue;
        }
        files.set(path, {
          sourcePath: path,
          rel: path.slice(base.length + 1),
          size: item.size,
          contentType: item.contentType,
        });
      }
      cursor = page.cursor;
      guard += 1;
    } while (cursor && guard < 50);
  }

  await walk(base);
  return [...files.values()];
}

async function ensureRemoteParents(driver: StorageDriver, filePath: string) {
  if (!driver.mkdir) return;
  const parts = filePath.split("/").filter(Boolean);
  parts.pop();
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    await driver.mkdir(acc);
  }
}

export async function copyFolderEntries(input: {
  src: StorageDriver;
  dst: StorageDriver;
  entries: TransferEntry[];
  targetKey: string;
  toPrimary?: { bucketName: string; userId: string; transferId: string };
}) {
  if (input.entries.length > CROSS_TRANSFER_MAX_FILES) {
    throw httpError(413, "Folder is too large for a live transfer; use a sync job");
  }
  const target = basePath(input.targetKey);
  if (!input.entries.length) {
    if (input.toPrimary) {
      await ensurePath(input.toPrimary.bucketName, `${target}/.folder`, input.toPrimary.userId, true);
    } else if (input.dst.mkdir) {
      await input.dst.mkdir(target);
    }
    return { bytes: 0 };
  }
  let bytes = 0;
  for (const entry of input.entries) {
    const dest = joinKey(target, entry.rel);
    if (await input.dst.head(dest)) {
      throw httpError(409, "A file or folder already exists at the target path");
    }
    if (input.toPrimary) {
      const existing = await fileRepository.getByPath(input.toPrimary.bucketName, dest);
      if (existing) throw httpError(409, "A file or folder already exists at the target path");
      const commit = await prepareSystemWrite({
        bucketName: input.toPrimary.bucketName,
        path: dest,
        userId: input.toPrimary.userId,
        id: `${input.toPrimary.transferId}:${entry.rel}`,
        source: "web:transfer",
        createOnly: true,
      });
      const result = await transferObject(input.src, input.dst, entry.sourcePath, dest, "copy", commit);
      bytes += result.bytes;
    } else {
      await ensureRemoteParents(input.dst, dest);
      const result = await transferObject(input.src, input.dst, entry.sourcePath, dest, "copy");
      bytes += result.bytes;
    }
  }
  return { bytes };
}

export async function removePrimaryTree(bucketName: string, folderId: string) {
  await deleteFiles(bucketName, [folderId]);
}

export async function removeRemoteTree(driver: StorageDriver, root: string, entries: TransferEntry[]) {
  for (const entry of entries) await driver.delete(entry.sourcePath);
  await driver.delete(basePath(root));
  await driver.delete(`${basePath(root)}/`);
}
