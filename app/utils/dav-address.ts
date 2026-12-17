export function formatDavAddress(url: string) {
  return url.replace(/^https?:\/\//i, "");
}
