export const ASIDE_STORAGE_KEY = "folder-aside";
export const ASIDE_OPEN = "open";
export const ASIDE_CLOSED = "closed";
export const DESKTOP_ASIDE_QUERY = "(min-width: 640px)";

export function parseAsidePreference(
  raw: string | null | undefined
): boolean | null {
  if (raw === ASIDE_OPEN) return true;
  if (raw === ASIDE_CLOSED) return false;
  return null;
}

export function defaultAsideOpen(isDesktop: boolean): boolean {
  return isDesktop;
}

export function resolveAsideOpen(
  raw: string | null | undefined,
  isDesktop: boolean
): boolean {
  const stored = parseAsidePreference(raw);
  return stored === null ? defaultAsideOpen(isDesktop) : stored;
}

function stripSlash(path: string) {
  return path.length > 1 ? path.replace(/\/$/, "") : path;
}

// Settings is one sidebar destination. In-page hashes (#storage, #sync-defaults)
// stay on that single item, so do not add a second /settings#… link.
export function isAsideItemActive(to: string, path: string, hash: string): boolean {
  const [itemPath, itemHash] = to.split("#");
  const normalized = stripSlash(itemPath || "/");
  const current = stripSlash(path || "/");
  if (normalized === "/settings") return current === "/settings";
  if (normalized.startsWith("/mount/")) {
    return current === normalized || current.startsWith(`${normalized}/`);
  }
  if (itemHash) return current === normalized && hash === `#${itemHash}`;
  return current === normalized;
}

