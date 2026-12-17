import { legacySystemId, systemFileSegments, systemFileUrl } from "../../shared/utils/system-file-url";
import { indexKey, readDirectory, readFileIndex } from "../storage/file-index";
import type { BackgroundTask } from "./background";
import type { FolderBucket } from "../sync/r2-bucket";
import type { FileRecord } from "../storage/types";
import { toDisplayPath } from "./namespace";

type FileLookup = Pick<Awaited<ReturnType<typeof readFileIndex>>, "byId" | "children">;

export function resolveSystemFileLocation(
  index: FileLookup,
  bucketName: string,
  userId: string,
  encoded: string,
  legacyOnly = false,
): { redirect: string } | { record: FileRecord } | null {
  function isLive(row: FileRecord): boolean {
    return row.bucketName === bucketName && row.userId === userId && !row.deletedAt;
  }

  function resolvePath(segments: string[]): FileRecord | null {
    let parentId = "root";
    let match: FileRecord | null = null;
    for (const [position, name] of segments.entries()) {
      match = null;
      for (const row of index.children.get(indexKey(bucketName, parentId)) ?? []) {
        if (row.name !== name || !isLive(row)) continue;
        // A folder wins a file/folder collision so its descendants and their
        // parent links resolve consistently. Within each kind, use stable IDs.
        if (!match ||
            (row.type === "folder" && match.type !== "folder") ||
            ((row.type === "folder") === (match.type === "folder") && row.id < match.id)) {
          match = row;
        }
      }
      if (!match || (position < segments.length - 1 && match.type !== "folder")) return null;
      parentId = match.id;
    }
    return match;
  }

  const id = legacySystemId(encoded);
  const old = id && (index.byId.get(id) ?? index.byId.get(id.toUpperCase()));
  if (old && old.bucketName === bucketName && old.userId === userId) {
    if (!isLive(old)) return null;
    const path = toDisplayPath(bucketName, old.path);
    if (!path || !resolvePath(path.split("/"))) return null;
    return { redirect: systemFileUrl(path) };
  }

  const segments = !legacyOnly && systemFileSegments(encoded);
  const record = segments ? resolvePath(segments) : null;
  return record ? { record } : null;
}

/**
 * Layered variant used by navigation: resolves root/first-level paths from the
 * compact L2 snapshot and walks lazily-built directory shards for deeper
 * folders, without parsing the full index for normal navigation.
 */
export async function resolveSystemFileLocationLayered(
  bucket: FolderBucket,
  bucketName: string,
  userId: string,
  encoded: string,
  legacyOnly = false,
  schedule?: BackgroundTask,
): Promise<{ redirect: string } | { record: FileRecord } | null> {
  function pick(rows: FileRecord[], name: string): FileRecord | null {
    let match: FileRecord | null = null;
    for (const row of rows) {
      if (row.name !== name || row.bucketName !== bucketName || row.userId !== userId || row.deletedAt) continue;
      if (!match ||
          (row.type === "folder" && match.type !== "folder") ||
          ((row.type === "folder") === (match.type === "folder") && row.id < match.id)) {
        match = row;
      }
    }
    return match;
  }

  async function resolveSegments(segments: string[]): Promise<FileRecord | null> {
    let parentId = "root";
    let match: FileRecord | null = null;
    for (const [position, name] of segments.entries()) {
      const directory = await readDirectory(bucket, bucketName, parentId, schedule);
      match = pick(directory.records, name);
      if (!match) {
        // A stale cross-isolate cache may miss a just-created folder; revalidate once.
        const fresh = await readDirectory(bucket, bucketName, parentId, schedule, true);
        match = pick(fresh.records, name);
      }
      if (!match || (position < segments.length - 1 && match.type !== "folder")) return null;
      parentId = match.id;
    }
    return match;
  }

  const id = legacySystemId(encoded);
  if (id) {
    const index = await readFileIndex(bucket, false, schedule);
    const old = index.byId.get(id) ?? index.byId.get(id.toUpperCase());
    if (old && old.bucketName === bucketName && old.userId === userId) {
      if (old.deletedAt) return null;
      const path = toDisplayPath(bucketName, old.path);
      if (!path) return null;
      return await resolveSegments(path.split("/")) ? { redirect: systemFileUrl(path) } : null;
    }
  }
  if (legacyOnly) return null;
  const segments = systemFileSegments(encoded);
  if (!segments) return null;
  const record = await resolveSegments(segments);
  return record ? { record } : null;
}
