import type { FileRecord } from "../storage/types";

type Item = Pick<FileRecord, "id" | "bucketName" | "deletedAt" | "type" | "name" | "size" | "path">;

export function validDownloadIds(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= 1000 &&
    ids.every(id => typeof id === "string" && id.length > 0);
}

export function expandDownloads(bucket: string, ids: string[], byId: ReadonlyMap<string, Item>,
  children: (id: string) => Item[]) {
  const files: { id: string; path: string; size: number; name: string }[] = [];
  const seen = new Set<string>();
  let totalSize = 0;
  const stack = ids.map(id => ({ item: byId.get(id), prefix: "" }));
  // Pop ancestors before selected descendants, including nested selected folders.
  stack.sort((a, b) => (b.item?.path.length ?? 0) - (a.item?.path.length ?? 0));
  while (stack.length) {
    const { item, prefix } = stack.pop()!;
    if (!item || item.deletedAt || item.bucketName !== bucket || seen.has(item.id)) continue;
    seen.add(item.id);
    const path = prefix + item.name;
    if (item.type === "folder") {
      for (const child of children(item.id)) stack.push({ item: child, prefix: path + "/" });
    } else {
      files.push({ id: item.id, name: item.name, path, size: item.size });
      totalSize += item.size;
    }
  }
  return { files, count: files.length, totalSize };
}
