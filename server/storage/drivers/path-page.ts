/** Resume a relisted directory by path so removing earlier entries cannot shift the page. */
export function pathPage<T extends { path: string }>(entries: T[], limit: number, after?: string) {
  const ordered = entries.filter(entry => after === undefined || entry.path > after)
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const items = ordered.slice(0, limit);
  return { items, after: ordered.length > limit ? items.at(-1)?.path : undefined };
}
