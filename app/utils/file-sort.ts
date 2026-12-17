export const DEFAULT_SORT_BY = "updatedAt";
export const DEFAULT_SORT_ORDER = "desc";

export type SortableMountItem = {
  id?: string;
  name?: string;
  updatedAt?: number | null;
};

function validTime(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

export function sortMountItems<T extends SortableMountItem>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const at = validTime(a.updatedAt);
    const bt = validTime(b.updatedAt);
    if (at !== null && bt !== null && at !== bt) return bt - at;
    if (at !== null && bt === null) return -1;
    if (at === null && bt !== null) return 1;
    return (
      (a.name || "").localeCompare(b.name || "") ||
      (a.id || "").localeCompare(b.id || "")
    );
  });
}
