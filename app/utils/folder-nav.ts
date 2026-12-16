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

// Inside a folder the breadcrumb includes the current folder. The back
// target is the previous crumb, or home when this folder sits at the root.
export function parentFromBreadcrumb(
  breadcrumb: { id: string; name: string }[] | null | undefined,
  home: NavTarget
): NavTarget {
  const items = breadcrumb || [];
  if (items.length <= 1) return home;
  const parent = items[items.length - 2];
  return { label: parent.name, to: `/${parent.id}` };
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
  if (!parentParts.length) {
    return { label: displayName(rootLabel), to: `/mount/${mountPath}/` };
  }
  return {
    label: displayName(parentParts[parentParts.length - 1]),
    to: `/mount/${mountPath}/${parentParts.join("/")}`,
  };
}
