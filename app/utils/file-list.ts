import { fileTypes } from "../../shared/utils/constants";

export const FILE_LIST_GRID =
  "grid w-full min-w-0 items-center grid-cols-[minmax(0,1fr)_auto] gap-2 px-2 @min-[36rem]/content:grid-cols-[minmax(0,42fr)_minmax(0,18fr)_minmax(0,25fr)_minmax(0,15fr)_auto] @min-[36rem]/content:gap-3 @min-[36rem]/content:px-3";

export const FILE_NAME_BUTTON =
  "min-w-0 flex-1 text-left max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary";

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
  "powerpoint",
  "other",
]);

export function fileKindKey(type: string) {
  const kind = Object.hasOwn(fileTypes, type) ? fileTypes[type] : type;
  if (kind === "csv") return "excel";
  return kindKeys.has(kind) ? kind : "other";
}

const kindIcons: Partial<Record<string, string>> = {
  folder: "lucide:folder",
  image: "lucide:image",
  video: "lucide:video",
  audio: "lucide:music-2",
  document: "lucide:file-text",
  pdf: "lucide:file-text",
  text: "lucide:file-text",
  word: "lucide:file-text",
  markdown: "lucide:file-text",
  json: "lucide:file-json",
  archive: "lucide:archive",
  excel: "lucide:sheet",
  powerpoint: "lucide:presentation",
  html: "lucide:file-code",
};

export function fileKindIcon(type: string) {
  return kindIcons[fileKindKey(type)] ?? "lucide:file";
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
