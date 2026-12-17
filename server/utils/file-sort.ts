type SortQuery = Record<string, unknown>;

type SortableFile = {
  id: string;
  name: string;
};

function tieBreak(a: SortableFile, b: SortableFile) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export function sortFiles<T extends SortableFile>(
  list: T[],
  queryString: SortQuery
): T[] {
  const sortBy = (queryString.sortBy as string) || "updatedAt";
  const order = (queryString.order as string) || "desc";
  const dir = order === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    if (sortBy === "name") {
      return a.name.localeCompare(b.name) * dir || a.id.localeCompare(b.id);
    }
    const av = (a as unknown as Record<string, unknown>)[sortBy];
    const bv = (b as unknown as Record<string, unknown>)[sortBy];
    const an = typeof av === "number" ? av : 0;
    const bn = typeof bv === "number" ? bv : 0;
    return (an - bn) * dir || tieBreak(a, b);
  });
}
