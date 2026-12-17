import { ulid } from "ulidx";
import { getContentType, getFileType } from "../../shared/utils/helper";
import { FILE_INDEX_KEY, invalidateFileIndex, resetDirectoryIndexes, type FileIndex } from "../storage/file-index";
import { SCHEMA_VERSION, type FileRecord } from "../storage/types";
import { pause, putJson, quotedEtag, readJson, readText, type FolderBucket, type FolderHead } from "../sync/r2-bucket";
import { ETAG_RETRY_LIMIT } from "../sync/r2-layout";
import { isStateEntry } from "./state-folder";

export type IndexMode = "rebuild" | "update";
type Scope = { name: string; userId: string };
export type IndexResult = {
  scanned: number; added: number; removed: number; updated: number;
  kept: number; missing: number; durationMs: number;
};

export function requireIndexBucket(bucket: FolderBucket | null) {
  if (!bucket) throw Object.assign(new Error("System R2 binding is unavailable"), { statusCode: 503 });
  return bucket;
}

export async function fileIndexStatus(bucket: FolderBucket) {
  const row = await bucket.get(FILE_INDEX_KEY);
  if (!row) return { count: 0, bytes: 0, updatedAt: null, path: FILE_INDEX_KEY };
  const raw = await readText(row);
  const index = JSON.parse(raw) as FileIndex;
  return { count: index.records.length, bytes: new TextEncoder().encode(raw).byteLength,
    updatedAt: index.updatedAt, path: FILE_INDEX_KEY };
}

/** NuxtHub decodes a stored record path once before accessing the binding. */
export function nativeBodyKey(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function indexPath(key: string) {
  return key.replaceAll("%", "%25");
}

function inScope(file: FileRecord, scope: Scope) {
  return file.bucketName === scope.name && file.userId === scope.userId &&
    (!file.storageId || file.storageId === "primary");
}

export async function reconcileFileIndex(
  bucket: FolderBucket, scope: Scope, mode: IndexMode,
  progress: (scanned: number, attempt: number) => void = () => {},
): Promise<IndexResult> {
  const started = Date.now();
  let original: Map<string, FileRecord> | undefined;
  for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
    const current = await readJson<FileIndex>(bucket, FILE_INDEX_KEY);
    const index: FileIndex = current?.value ?? { version: 1, updatedAt: 0, records: [], favorites: {} };
    const byId = new Map(index.records.map(file => [file.id, file]));
    original ??= byId;
    const protectedIds = new Set<string>();
    const protectedKeys = new Set<string>();
    for (const id of new Set([...original.keys(), ...byId.keys()])) {
      const before = original.get(id);
      const after = byId.get(id);
      if (attempt === 1 || JSON.stringify(before) === JSON.stringify(after)) continue;
      protectedIds.add(id);
      for (const file of [before, after]) {
        if (file && inScope(file, scope)) protectedKeys.add(nativeBodyKey(file.trashKey || file.path));
      }
    }

    const bodies = new Map<string, FolderHead>();
    progress(0, attempt);
    for (const prefix of [`${scope.name}/`, `.trash/${scope.name}/`]) {
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, cursor, limit: 500, include: ["httpMetadata"] });
        for (const body of page.objects) {
          const key = body.key;
          if (!key || !key.startsWith(prefix) || key === prefix || key.endsWith("/") ||
              key.slice(prefix.length).split("/").some(part => !part || part === "." || part === "..") ||
              /[\\\u0000-\u001f]/.test(key) ||
              isStateEntry(key.slice(prefix.length))) continue;
          bodies.set(key, body);
        }
        progress(bodies.size, attempt);
        if (!page.truncated) break;
        if (!page.cursor || page.cursor === cursor) throw new Error("R2 listing could not continue");
        cursor = page.cursor;
      } while (cursor);
    }

    const result = { scanned: bodies.size, added: 0, removed: 0, updated: 0, kept: 0, missing: 0, durationMs: 0 };
    const records: FileRecord[] = [];
    const removed = new Set<string>();
    const folders = new Map<string, FileRecord>();
    const liveFiles = new Set<string>();
    for (const file of index.records) {
      if (!inScope(file, scope)) {
        records.push(file);
        continue;
      }
      const path = nativeBodyKey(file.path);
      if (isStateEntry(path, scope.name)) {
        removed.add(file.id);
        continue;
      }
      if (file.type === "folder") {
        if (!file.deletedAt) folders.set(path, file);
        records.push(file);
        result.kept++;
        continue;
      }
      const key = nativeBodyKey(file.deletedAt ? file.trashKey ?? "" : file.path);
      const body = bodies.get(key);
      bodies.delete(key);
      if (protectedIds.has(file.id)) {
        records.push(file);
        result.kept++;
      } else if (body) {
        const { bodyMissing, ...present } = file;
        const next = { ...present, size: body.size ?? file.size, etag: quotedEtag(body) || file.etag };
        records.push(next);
        if (bodyMissing || next.size !== file.size || next.etag !== file.etag) result.updated++;
        else result.kept++;
      } else {
        // Keep a first observation available for recovery, including interrupted moves.
        result.missing++;
        if (mode === "rebuild" && file.bodyMissing) {
          removed.add(file.id);
        } else {
          records.push({ ...file, bodyMissing: true });
          if (file.bodyMissing) result.kept++;
          else result.updated++;
        }
      }
      if (!file.deletedAt && !removed.has(file.id)) liveFiles.add(path);
    }

    const folderFor = (path: string, at: number): string | undefined => {
      if (path === scope.name) return "root";
      if (liveFiles.has(path)) return;
      const existing = folders.get(path);
      if (existing) return existing.id;
      const parentId = folderFor(path.slice(0, path.lastIndexOf("/")), at);
      if (!parentId) return;
      const folder: FileRecord = {
        schemaVersion: SCHEMA_VERSION, id: ulid(), parentId, path: indexPath(path),
        name: path.split("/").at(-1)!, contentType: "folder", type: "folder", size: 0, count: 0,
        bucketName: scope.name, userId: scope.userId, createdAt: at, updatedAt: at,
      };
      records.push(folder);
      folders.set(path, folder);
      result.added++;
      return folder.id;
    };

    for (const [key, body] of bodies) {
      if (protectedKeys.has(key)) continue;
      const trashPrefix = `.trash/${scope.name}/`;
      const trashed = key.startsWith(trashPrefix);
      const [stamp, ...rest] = trashed ? key.slice(trashPrefix.length).split("/") : [];
      const deletedAt = trashed ? Date.parse(stamp ?? "") : null;
      const path = trashed ? rest.join("/") : key;
      if (!path.startsWith(`${scope.name}/`) || isStateEntry(path, scope.name) ||
          (trashed && (!deletedAt || new Date(deletedAt).toISOString() !== stamp))) continue;
      if (!trashed && (folders.has(path) || liveFiles.has(path))) continue;
      const at = body.uploaded?.getTime() ?? started;
      const parent = path.slice(0, path.lastIndexOf("/"));
      const parentId = trashed ? folders.get(parent)?.id ?? "root" : folderFor(parent, at);
      if (!parentId) continue;
      const contentType = body.httpMetadata?.contentType || getContentType(path) || "application/octet-stream";
      records.push({
        schemaVersion: SCHEMA_VERSION, id: ulid(), name: path.split("/").at(-1) || path,
        path: indexPath(path), size: body.size ?? 0, etag: quotedEtag(body) || undefined,
        type: getFileType(contentType) || "other", contentType, count: 0, parentId, bucketName: scope.name, recoveredFromBody: true,
        userId: scope.userId, createdAt: at, updatedAt: at, deletedAt, trashKey: trashed ? indexPath(key) : null,
      });
      if (!trashed) liveFiles.add(path);
      result.added++;
    }

    result.removed = removed.size;
    const favorites = Object.fromEntries(Object.entries(index.favorites)
      .map(([user, ids]) => [user, ids.filter(id => !removed.has(id))]));
    const next = { ...index, records, favorites, updatedAt: Date.now() };
    if (await putJson(bucket, FILE_INDEX_KEY, next, current?.etag ?? "*")) {
      invalidateFileIndex(bucket);
      await resetDirectoryIndexes(bucket);
      return { ...result, durationMs: Date.now() - started };
    }
    if (attempt < ETAG_RETRY_LIMIT) await pause(attempt);
  }
  throw Object.assign(new Error("File index changed concurrently. Try again."), { statusCode: 409 });
}
