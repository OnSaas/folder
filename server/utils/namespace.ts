import { cleanPath } from "../../shared/utils/helper";

// The primary storage (R2) keeps its internal object keys and KV path indexes
// prefixed with the bucket name (e.g. `files/docs/a.txt`). That prefix is an
// implementation detail: URLs, breadcrumbs and API responses never expose it.
// These helpers map between the two forms at the resolution layer only — the
// stored keys and metadata are never rewritten.

export function toObjectPath(bucketName: string, displayPath: string): string {
  const rel = cleanPath(String(displayPath || ""));
  if (!rel) return bucketName;
  return `${bucketName}/${rel}`;
}

export function toDisplayPath(bucketName: string, objectPath: string): string {
  const path = cleanPath(String(objectPath || ""));
  if (path === bucketName) return "";
  if (path.startsWith(`${bucketName}/`)) return path.slice(bucketName.length + 1);
  return path;
}
