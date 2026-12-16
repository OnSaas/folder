import { isFolderDescendant, MAX_SYNC_FOLDERS } from "../../shared/utils/sync-scope";
import { sanitizeObjectPath } from "./object-path";

export function scopeError(message: string, status = 400) {
  return Object.assign(new Error(message), { statusCode: status, status });
}

export function normalizeSyncFolder(input: unknown): string {
  if (typeof input !== "string" || input.length > 1024 ||
    /^[a-z][a-z\d+.-]*:/i.test(input) || /[\\\u0000-\u001f\u007f]/.test(input)) {
    throw scopeError("Choose a valid relative folder path");
  }
  const path = input.replace(/\/$/, "");
  if (!path || path.split("/").some(part => !part || part === "." || part === "..") ||
    path === ".trash" || isFolderDescendant(path, ".trash") || sanitizeObjectPath(path) !== path) {
    throw scopeError("Choose a valid relative folder path");
  }
  return path;
}

export function normalizeSyncFolders(input: unknown, sourcePrefix: string): string[] {
  if (!Array.isArray(input) || input.length > MAX_SYNC_FOLDERS) {
    throw scopeError(`Choose up to ${MAX_SYNC_FOLDERS} folders`);
  }
  const folders = input.map(normalizeSyncFolder);
  for (const [index, path] of folders.entries()) {
    if (sourcePrefix && path !== sourcePrefix && !isFolderDescendant(path, sourcePrefix)) {
      throw scopeError("Selected folders must be inside the source path");
    }
    if (folders.some((other, otherIndex) => index !== otherIndex &&
      (path === other || isFolderDescendant(path, other)))) {
      throw scopeError("Choose distinct folders without selecting both a folder and its subfolder");
    }
  }
  return folders;
}
