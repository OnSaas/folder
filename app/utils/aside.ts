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
