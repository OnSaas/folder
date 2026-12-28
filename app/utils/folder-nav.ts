import { systemFileUrl } from "../../shared/utils/system-file-url";
import { displayName } from "./helper";

export type NavTarget = { label: string; to: string };

// Nuxt encoded the optional catch-all `[[...path]]` into a route that never
// matched. `/mount/:slug(.*)*` keeps the mount name in the first segment.
export function mountSegments(params: {
  slug?: unknown;
  mountPath?: unknown;
  path?: unknown;
}): string[] {
  const slug = params.slug;
  if (Array.isArray(slug)) return slug.map(String).filter(Boolean);
  if (typeof slug === "string" && slug) return slug.split("/").filter(Boolean);
  const mount = String(params.mountPath || "");
  const raw = params.path;
  const rest = Array.isArray(raw) ? raw.map(String) : String(raw || "").split("/");
  return [mount, ...rest].filter(Boolean);
}

export function parentFromSystemPath(path: string, rootLabel: string): NavTarget {
  const parts = path.split("/").slice(0, -1);
  return {
    label: parts[parts.length - 1] ?? rootLabel,
    to: systemFileUrl(parts.join("/")),
  };
}

// Mount roots have no parent entry. Deeper paths go up one segment.
export function parentFromMountPath(
  mountPath: string,
  restPath: string,
  rootLabel: string
): NavTarget | null {
  const parts = String(restPath || "").split("/").filter(Boolean);
  if (!parts.length) return null;
  const parentParts = parts.slice(0, -1);
  return {
    label: displayName(parentParts.at(-1) ?? rootLabel),
    to: mountFolderUrl(mountPath, parentParts),
  };
}

export function systemAncestors(path: string, rootLabel: string): NavTarget[] {
  const parts = path.split("/");
  return parts.map((_, index) =>
    parentFromSystemPath(parts.slice(0, index + 1).join("/"), rootLabel)
  );
}

export function mountFolderUrl(mountPath: string, parts: string[]): string {
  return `/mount/${encodeURIComponent(mountPath)}/${parts.map(encodeURIComponent).join("/")}`;
}

export function mountAncestors(mountPath: string, restPath: string, rootLabel: string): NavTarget[] {
  const parts = restPath.split("/").filter(Boolean);
  return parts.flatMap((_, index) => {
    const parent = parentFromMountPath(mountPath, parts.slice(0, index + 1).join("/"), rootLabel);
    return parent ? [parent] : [];
  });
}
