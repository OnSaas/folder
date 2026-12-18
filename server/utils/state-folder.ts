import { sanitizeObjectPath } from "./object-path";

export const STATE_FOLDER = ".folder";

/**
 * True when `path` is the hidden state directory at the root of a listing
 * or sync prefix. A nested directory that is also named `.folder` is not.
 */
export function isStateRelPath(path: string): boolean {
  const clean = sanitizeObjectPath(path);
  return clean === STATE_FOLDER || clean.startsWith(`${STATE_FOLDER}/`);
}

export function isTrashPath(path: string): boolean {
  const clean = sanitizeObjectPath(path);
  return clean === ".trash" || clean.startsWith(".trash/");
}

/** System object key `{bucket}/.folder` or the raw bucket-root `.folder/` prefix. */
export function isHiddenUserPath(bucketName: string, fullPath: string): boolean {
  const clean = sanitizeObjectPath(fullPath);
  if (isStateRelPath(clean) || isTrashPath(clean)) return true;
  const bucket = sanitizeObjectPath(bucketName);
  if (!bucket || !clean.startsWith(`${bucket}/`)) return false;
  const relative = clean.slice(bucket.length + 1);
  return isStateRelPath(relative) || isTrashPath(relative);
}

export function isReservedRootName(name: string, atRoot: boolean): boolean {
  return atRoot && name.trim() === STATE_FOLDER;
}

/**
 * True when `path` is the state directory or trash at the root of `prefix`.
 * A nested directory that happens to be named `.folder` is left alone.
 */
export function isStateEntry(path: string, prefix = ""): boolean {
  const clean = sanitizeObjectPath(path);
  if (isTrashPath(clean) || isStateRelPath(clean)) return true;
  const base = sanitizeObjectPath(prefix);
  if (!base || clean === base || !clean.startsWith(`${base}/`)) return false;
  const relative = clean.slice(base.length + 1);
  return isStateRelPath(relative) || isTrashPath(relative);
}

/** Job prefixes that would read or write the reserved system-root state directory. */
export function isReservedSyncPrefix(prefix: string, bucketName = ""): boolean {
  const clean = sanitizeObjectPath(prefix);
  if (!clean) return false;
  if (isTrashPath(clean) || isStateRelPath(clean)) return true;
  const bucket = sanitizeObjectPath(bucketName);
  if (!bucket) return false;
  return isHiddenUserPath(bucket, clean) || isHiddenUserPath(bucket, `${bucket}/${clean}`);
}
