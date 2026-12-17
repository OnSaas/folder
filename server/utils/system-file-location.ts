import { legacySystemId, systemFileSegments, systemFileUrl } from "../../shared/utils/system-file-url";
import { indexKey, type readFileIndex } from "../storage/file-index";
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
