import type { BackgroundTask } from "../utils/background";
import { createHash } from "node:crypto";
import { getContentType } from "../../shared/utils/helper";
import { filePreview } from "../../shared/utils/file-preview";
import { fileRepository } from "../repositories/file";
import { storageRepository } from "../repositories/storage";
import { copySystemNode, prepareSystemWrite } from "../services/files";
import { getDriver } from "../storage/drivers";
import type { BucketRecord, FileRecord } from "../storage/types";
import { deleteFiles, ensurePath, moveFile, renameFile, restoreFiles, searchFiles } from "../utils/db";
import { withFileEventOutbox } from "../utils/file-event-outbox";
import { withFileMutationLock } from "../utils/file-mutation-lock";
import { assertWritable, cachedList, invalidateList, resolveMount } from "../utils/mounts";
import { toDisplayPath, toObjectPath } from "../utils/namespace";
import { sanitizeObjectPath } from "../utils/object-path";
import { retentionAfterUpload } from "../utils/retention";
import { isHiddenUserPath, isStateEntry } from "../utils/state-folder";
import { InputError, ToolError, page, type ToolHandlers } from "./result";

const UPLOAD_BYTES = 1024 * 1024;
const TEXT_BYTES = 64 * 1024;

function relativePath(raw: string) {
  if (raw.split("/").includes("..") || /[\u0000-\u001f\u007f]/.test(raw)) {
    throw new InputError("Use a relative path with no traversal, reserved root or empty segments");
  }
  let clean: string;
  try {
    clean = sanitizeObjectPath(raw);
  } catch {
    throw new InputError("Invalid relative path");
  }
  if (raw !== clean || isStateEntry(clean)) {
    throw new InputError("Use a relative path with no traversal, reserved root or empty segments");
  }
  return clean;
}

function fileName(raw: string) {
  if (relativePath(raw) !== raw || raw.includes("/")) throw new InputError("Expected a single file or folder name");
  return raw;
}

function visible(bucket: BucketRecord, file: FileRecord) {
  return file.bucketName === bucket.name && file.userId === bucket.userId &&
    (!file.storageId || file.storageId === "primary") && !isHiddenUserPath(bucket.name, file.path) &&
    !isStateEntry(toDisplayPath(bucket.name, file.path));
}

function metadata(file: FileRecord) {
  return {
    id: file.id, name: file.name, path: toDisplayPath(file.bucketName, file.path),
    parentId: file.parentId, type: file.type, contentType: file.contentType,
    size: file.size, createdAt: file.createdAt, updatedAt: file.updatedAt, deletedAt: file.deletedAt,
  };
}

async function liveFile(bucket: BucketRecord, id: string, schedule?: BackgroundTask) {
  const file = await fileRepository.get(id, schedule);
  if (!file || file.deletedAt || !visible(bucket, file)) throw new ToolError("File or folder not found");
  return file;
}

async function folder(bucket: BucketRecord, id: string, schedule?: BackgroundTask) {
  if (id === "root") return { id, path: bucket.name };
  const file = await liveFile(bucket, id, schedule);
  if (file.type !== "folder") throw new ToolError("Destination must be a folder");
  return file;
}

async function fileMutation<T>(bucket: BucketRecord, operation: () => Promise<T>) {
  return withFileMutationLock(bucket.name, () => withFileEventOutbox("mcp", operation));
}

export const fileTools = {
  async file_list({ bucket, schedule }, { folderId, path, mount, storageId, cursor, offset, limit }) {
    if ((mount && storageId) || (folderId && (path !== undefined || mount || (storageId && storageId !== "primary")))) {
      throw new InputError("Choose one folder selector");
    }
    const rel = relativePath(path ?? "");
    if (storageId && storageId !== "primary") {
      const storage = await storageRepository.get(storageId);
      if (!storage) throw new ToolError("Storage not found");
      mount = storage.mountPath;
    }
    if (mount && mount !== "primary") {
      if (offset !== undefined || limit !== undefined) throw new InputError("Use cursor for mount pagination");
      const { rec, driver } = await resolveMount(mount);
      return cachedList(rec, driver, rel, cursor);
    }
    if (cursor !== undefined) throw new InputError("Use offset and limit for system folders");
    let id = folderId ?? "root";
    if (rel) {
      const row = await fileRepository.getByPath(bucket.name, toObjectPath(bucket.name, rel), schedule);
      if (!row || row.type !== "folder" || row.deletedAt || !visible(bucket, row)) throw new ToolError("Folder not found");
      id = row.id;
    } else {
      await folder(bucket, id, schedule);
    }
    const start = offset ?? 0;
    const size = limit ?? 50;
    let skipped = 0;
    const items = await fileRepository.selectChildren(bucket.name, id, row => {
      if (row.deletedAt || !visible(bucket, row) || skipped++ < start) return;
      return metadata(row);
    }, size + 1, schedule);
    const nextOffset = items.length > size ? start + size : null;
    return { items: items.slice(0, size), nextOffset };
  },
  async file_search({ bucket }, { query, limit }) {
    return { items: await searchFiles(bucket.name, query, limit, bucket.userId) };
  },
  async file_stat({ bucket }, { id }) {
    return metadata(await liveFile(bucket, id));
  },
  async file_mkdir({ bucket }, { path, mount }) {
    const rel = relativePath(path);
    if (mount && mount !== "primary") {
      const { rec, driver } = await resolveMount(mount);
      assertWritable(rec);
      if (!driver.mkdir) throw new ToolError("This storage cannot create folders");
      await driver.mkdir(rel);
      await invalidateList(rec, rel);
      return { path: rel };
    }
    return fileMutation(bucket, async () => {
      const result = await ensurePath(bucket.name, toObjectPath(bucket.name, rel), bucket.userId);
      return { id: result.id, path: rel };
    });
  },
  async file_rename({ bucket }, { id, name }) {
    const next = fileName(name);
    return fileMutation(bucket, async () => {
      await liveFile(bucket, id);
      return renameFile(bucket.name, id, next);
    });
  },
  async file_move({ bucket }, { id, parentId, name }) {
    const next = name === undefined ? undefined : fileName(name);
    return fileMutation(bucket, async () => {
      const source = await liveFile(bucket, id);
      const parent = await folder(bucket, parentId);
      if (source.type === "folder" && (parent.path === source.path || parent.path.startsWith(source.path + "/"))) {
        throw new ToolError("A folder cannot be moved into itself");
      }
      return moveFile(bucket.name, id, parentId, next);
    });
  },
  async file_copy({ bucket }, { id, name }) {
    const next = fileName(name);
    return withFileMutationLock(bucket.name, async () => {
      const source = await liveFile(bucket, id);
      const target = source.path.split("/").slice(0, -1).concat(next).join("/");
      if (await fileRepository.getByPath(bucket.name, target) || await getDriver().head(target)) {
        throw new ToolError("Destination already exists");
      }
      await withFileEventOutbox("mcp", () => copySystemNode(bucket.name, source, target, bucket.userId), { copyFrom: source.path });
      const copied = await fileRepository.getByPath(bucket.name, target);
      if (!copied) throw new ToolError("Copy could not be indexed");
      return metadata(copied);
    });
  },
  async file_delete({ bucket }, { id }) {
    return fileMutation(bucket, async () => {
      await liveFile(bucket, id);
      const result = await deleteFiles(bucket.name, [id]);
      if (!result.success) throw new ToolError("The item could not be moved to trash");
      return { success: true };
    });
  },
  async file_restore({ bucket }, { id }) {
    return fileMutation(bucket, async () => {
      const file = await fileRepository.get(id);
      if (!file?.deletedAt || !visible(bucket, file)) throw new ToolError("Trashed item not found");
      const result = await restoreFiles(bucket.name, [id]);
      if (!result.success || !result.restored) throw new ToolError("The item could not be restored");
      return result;
    });
  },
  async file_trash_list({ bucket }, args) {
    const rows = (await fileRepository.listTrash(bucket.userId)).filter(file => visible(bucket, file));
    rows.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
    const result = page(rows, args);
    return { ...result, items: result.items.map(metadata) };
  },
  async file_download({ bucket, origin }, { id }) {
    const file = await liveFile(bucket, id);
    if (file.type === "folder") throw new ToolError("Choose a file to download");
    const driver = getDriver();
    const meta = await driver.head(file.path, { legacyRead: true });
    if (!meta) throw new ToolError("File body not found");
    const result = {
      url: new URL("/api/files/download/" + encodeURIComponent(id), origin).href,
      authentication: "browser-session",
      size: meta.size,
    };
    if (meta.size > TEXT_BYTES || filePreview({ ...file, ...meta }).kind !== "text") return result;
    const object = await driver.get(file.path, { legacyRead: true });
    if (!object) throw new ToolError("File body not found");
    const reader = object.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let content = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return { ...result, content: content + decoder.decode() };
        size += value.byteLength;
        if (size > TEXT_BYTES) return result;
        content += decoder.decode(value, { stream: true });
      }
    } catch (error) {
      if (error instanceof TypeError) return result;
      throw error;
    } finally {
      await reader.cancel().catch(() => {});
    }
  },
  async file_upload({ bucket }, { path, base64 }) {
    const fullPath = toObjectPath(bucket.name, relativePath(path));
    const bytes = Buffer.from(base64, "base64");
    if (bytes.byteLength > UPLOAD_BYTES || bytes.toString("base64") !== base64) {
      throw new InputError("Use standard padded base64 encoding for at most 1 MiB");
    }
    return withFileMutationLock(bucket.name, async () => {
      if (await fileRepository.getByPath(bucket.name, fullPath)) throw new ToolError("Destination already exists");
      const write = await prepareSystemWrite({
        bucketName: bucket.name, path: fullPath, userId: bucket.userId,
        id: crypto.randomUUID(), source: "mcp", op: "put", createOnly: true,
      });
      const target = await write.put(bytes, { contentType: getContentType(fullPath), size: bytes.byteLength });
      if (target.size !== bytes.byteLength) throw new ToolError("Uploaded size does not match");
      const saved = await write.commit(target, createHash("sha256").update(bytes).digest("hex"));
      await retentionAfterUpload(bucket, saved.parentId, "web");
      return metadata(await liveFile(bucket, saved.id));
    });
  },
} satisfies Partial<ToolHandlers>;
