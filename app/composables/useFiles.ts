import { rememberNavigationResult } from "../utils/navigation-cache";
import { DEFAULT_SORT_BY, DEFAULT_SORT_ORDER } from "../utils/file-sort";

export const useFiles = (endpoint = "root", parentId = () => "root") => {
  const { t } = useI18n();
  const toast = useAppToast();
  const sortBy = ref(DEFAULT_SORT_BY);
  const order = ref(DEFAULT_SORT_ORDER);
  const filters = ref<any>(null);
  const files = useState<IFile[]>("files", () => []);
  const cache = useState<Record<string, FilesFetchResponse>>("file-list-cache", () => ({}));
  const loading = ref(true);
  const ready = ref(false);
  const error = ref("");
  const isEnd = ref<boolean>(true);

  const page = ref(1);
  let request = 0;
  let retryReset = true;
  const endpointUrl = () =>
    endpoint === "favorites" ? "/api/files/favorites"
      : endpoint === "recent" ? "/api/files/recent"
      : endpoint === "trash" ? "/api/files/trash"
      : `/api/files/list/${parentId()}`;
  const initialKey = JSON.stringify([endpointUrl(), { sortBy: sortBy.value, order: order.value }]);
  const initial = cache.value[initialKey];
  if (initial) {
    files.value = initial.data;
    isEnd.value = !initial.nextPage;
    ready.value = true;
  } else {
    files.value = [];
    isEnd.value = true;
    ready.value = false;
  }
  onScopeDispose(() => { request++; });
  const fetchFiles = async (reset: boolean, keepVisible = false) => {
    if (!reset && loading.value) return;
    const currentRequest = ++request;
    loading.value = true;
    error.value = "";
    const requestedPage = reset ? 1 : page.value + 1;
    const filterQuery: { [key: string]: any } = {};
    if (filters.value) {
      Object.entries(filters.value).forEach(([key, value]) => {
        // Only add the filter if it has a value (not null, undefined, or empty string)
        if (value !== null && value !== undefined && value !== "") {
          // Use bracket notation for filters
          filterQuery[`filters[${key}]`] = value;
        }
      });
    }
    const url = endpointUrl();
    const query = { sortBy: sortBy.value, order: order.value, ...filterQuery };
    const cacheKey = JSON.stringify([url, query]);
    if (reset && !keepVisible) {
      const cached = cache.value[cacheKey];
      ready.value = Boolean(cached);
      files.value = cached?.data ?? [];
      isEnd.value = !cached?.nextPage;
      page.value = 1;
    }
    try {
      const data = await $fetch<FilesFetchResponse>(
        url,
        { query: { page: requestedPage, ...query } },
      );
      if (currentRequest !== request) return;
      if (!data?.data) throw new Error();
      page.value = requestedPage;
      const merged = reset ? data.data : [...files.value, ...data.data];
      files.value = dedupeFiles(merged, { keepSamePath: endpoint === "trash" });
      isEnd.value = !data.nextPage;
      ready.value = true;
      if (reset) rememberNavigationResult(cache.value, cacheKey, { ...data, data: files.value });
    } catch (err) {
      if (currentRequest !== request) return;
      retryReset = reset;
      error.value = actionErrorMessage(err, t("errors.generic"), t("errors.serverBusy"));
      toast.add({ title: error.value, color: "error" });
    } finally {
      if (currentRequest === request) loading.value = false;
    }
  };
  const loadMore = () => {
    if (!isEnd.value) return fetchFiles(false);
  };
  const refresh = () => {
    // A user mutation can also affect other folders and the special lists.
    cache.value = {};
    return fetchFiles(true, true);
  };
  watch(
    [sortBy, order, filters],
    () => {
      fetchFiles(true);
    },
    { deep: true }
  );
  onMounted(() => {
    fetchFiles(true);
  });
  const onSort = (e: { sortBy: string; order: string }) => {
    sortBy.value = e.sortBy;
    order.value = e.order;
  };
  const onFilter = (e: any) => {
    filters.value = toRaw(e);
  };
  return {
    files,
    isEnd,
    loadMore,
    loading,
    ready,
    error,
    fetchFiles,
    onSort,
    onFilter,
    endpoint,
    refresh,
    retry: () => fetchFiles(retryReset),
  };
};
