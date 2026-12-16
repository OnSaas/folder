export const listColumnWidths = {
  name: "w-64",
  size: "w-24",
  modified: "w-36",
  type: "w-24",
  menu: "w-11",
} as const;

const kindKeys = new Set([
  "folder",
  "image",
  "video",
  "audio",
  "document",
  "pdf",
  "text",
  "markdown",
  "json",
  "archive",
  "word",
  "excel",
  "html",
  "other",
]);

export function fileKindKey(type: string) {
  return kindKeys.has(type) ? type : "other";
}

export function folderSizeText(
  file: {
    type?: string;
    size?: number | null;
    count?: number | null;
    folderBytes?: number | null;
  },
  format: (bytes: number) => string,
  items: (count: number) => string
) {
  if (file.type === "folder") {
    if (typeof file.folderBytes === "number" && file.folderBytes > 0) return format(file.folderBytes);
    if (file.folderBytes == null && typeof file.size === "number" && file.size > 0) {
      return format(file.size);
    }
    if (typeof file.count === "number") return items(file.count);
    return "—";
  }
  return file.size ? format(file.size) : "—";
}

export function omitFileIds<T extends { id: string }>(files: T[], ids: readonly string[]): T[] {
  if (!ids.length || !files.length) return files;
  const drop = new Set(ids);
  const next = files.filter((file) => !drop.has(file.id));
  return next.length === files.length ? files : next;
}

export function dedupeFiles<T extends { id?: string; path?: string | null }>(
  files: T[],
  options: { keepSamePath?: boolean } = {}
): T[] {
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const unique: T[] = [];
  for (const file of files) {
    if (file.id) {
      if (seenIds.has(file.id)) continue;
      seenIds.add(file.id);
    }
    if (!options.keepSamePath && file.path) {
      if (seenPaths.has(file.path)) continue;
      seenPaths.add(file.path);
    }
    unique.push(file);
  }
  return unique;
}
