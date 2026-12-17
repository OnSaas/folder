import { allowedExtensions, fileTypes } from "./constants";

export const TEXT_PREVIEW_LIMIT = 512 * 1024;

const extensions: Record<string, string> = {
  ...allowedExtensions,
  avif: "image/avif",
  mov: "video/quicktime",
  m4v: "video/mp4",
  m4a: "audio/mp4",
  aac: "audio/aac",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  markdown: "text/markdown",
  csv: "text/csv",
  log: "text/plain",
  xhtml: "application/xhtml+xml",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
  gz: "application/gzip",
  tgz: "application/gzip",
  tar: "application/x-tar",
  bz2: "application/x-bzip2",
  xz: "application/x-xz",
  exe: "application/vnd.microsoft.portable-executable",
  apk: "application/vnd.android.package-archive",
  iso: "application/x-iso9660-image",
};

const mimeAliases: Record<string, string> = {
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "image/jpg": "image/jpeg",
  "image/vnd.microsoft.icon": "image/x-icon",
  "application/x-zip-compressed": "application/zip",
  "application/x-rar-compressed": "application/vnd.rar",
  "application/x-gzip": "application/gzip",
};

const archiveTypes = new Set(["zip", "rar", "7z", "gz", "tar", "bz2", "xz"].map(ext => extensions[ext]));
const textTypes = new Set(["text/plain", "text/markdown", "text/csv", "text/css", "application/json", "application/xml", "application/yaml", "application/javascript", "text/javascript", "text/xml"]);
const previewTypes = new Set([
  ...Object.values(extensions).map(normalizeMime).filter(mime => /^(image|audio|video)\//.test(mime)),
  "application/pdf",
  ...textTypes,
]);

function normalizeMime(value?: string) {
  const mime = value?.split(";")[0]?.trim().toLowerCase() || "";
  return Object.hasOwn(mimeAliases, mime) ? mimeAliases[mime]! : mime;
}

function typeForMime(mime: string) {
  if (archiveTypes.has(mime)) return "archive";
  if (mime === "application/xhtml+xml") return "html";
  if (mime.startsWith("application/vnd.openxmlformats-officedocument.")) {
    if (mime.includes("wordprocessingml")) return "word";
    if (mime.includes("spreadsheetml")) return "excel";
    if (mime.includes("presentationml")) return "powerpoint";
  }
  if (Object.hasOwn(fileTypes, mime)) return fileTypes[mime]!;
  return mime.split("/")[0] || "other";
}

function extensionOf(name: string) {
  return /\.([^.]+)$/.exec(name.split("/").pop() || "")?.[1]?.toLowerCase();
}

export function classifyFileType(contentType?: string, name = "") {
  const extension = extensionOf(name);
  const byName = extension && Object.hasOwn(extensions, extension) ? normalizeMime(extensions[extension]) : "";
  return typeForMime(byName || normalizeMime(contentType));
}

type PreviewKind = "image" | "audio" | "video" | "pdf" | "text";

export function filePreview(file: { name: string; type?: string; contentType?: string; size?: number | null }) {
  const extension = extensionOf(file.name);
  const byName = extension && Object.hasOwn(extensions, extension) ? normalizeMime(extensions[extension]) : "";
  const mime = normalizeMime(file.contentType);
  const type = file.type === "folder" ? "folder" : classifyFileType(mime, file.name);

  // A generic MIME can be corrected by the extension. Conflicting specific
  // metadata disables inline rendering, except for equivalent plain text types.
  const generic = !mime || mime === "application/octet-stream";
  const compatible = !byName || generic || mime === byName ||
    (mime === "text/plain" && textTypes.has(byName)) ||
    (mime === "application/ogg" && (byName === "audio/ogg" || byName === "video/ogg"));
  const inlineMime = byName || mime;
  if (type === "folder" || (extension && !byName) || !compatible || !previewTypes.has(inlineMime)) {
    return { type, kind: null };
  }

  if (textTypes.has(inlineMime)) {
    if ((file.size ?? 0) > TEXT_PREVIEW_LIMIT) return { type, kind: null, tooLarge: true };
    return { type, kind: "text" as const, contentType: "text/plain; charset=utf-8" };
  }

  const kind: PreviewKind = inlineMime === "application/pdf" ? "pdf" : inlineMime.split("/")[0] as PreviewKind;
  return { type, kind, contentType: inlineMime };
}
