export const SYNC_PAGE = "/sync";

function stripTrailingSlash(pathname: string) {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname || "/";
}

// Transfer center used to be its own page. The combined sync page replaces it.
export function syncRedirectTarget(pathname: string): string | null {
  return stripTrailingSlash(pathname) === "/transfers" ? SYNC_PAGE : null;
}

// `/settings#sync` was the task list before it moved out of Settings.
export function legacySyncLocation(pathname: string, hash = ""): string | null {
  const fromPath = syncRedirectTarget(pathname);
  if (fromPath) return fromPath;
  const normalized = hash.startsWith("#") ? hash.slice(1) : hash;
  if (stripTrailingSlash(pathname) === "/settings" && normalized === "sync") return SYNC_PAGE;
  return null;
}
