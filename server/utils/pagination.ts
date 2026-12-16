export const PAGE_SIZE = 50;

export function paginateList<T>(list: T[], page: number, perPage = PAGE_SIZE) {
  const start = (page - 1) * perPage;
  const data = list.slice(start, start + perPage);
  const nextPage = start + data.length < list.length ? page + 1 : null;
  return { data, nextPage };
}
