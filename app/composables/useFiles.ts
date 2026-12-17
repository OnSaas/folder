import { DEFAULT_SORT_BY, DEFAULT_SORT_ORDER } from "../utils/file-sort";

export const useFiles = (endpoint = "root", parentId = () => "root") => {
  const { t } = useI18n();
  const toast = useAppToast();
  const sortBy = ref(DEFAULT_SORT_BY);
  const order = ref(DEFAULT_SORT_ORDER);
  const filters = ref<any>(null);
  const files = useState<IFile[]>("files", () => []);
  const loading = ref(false);
  const error = ref("");
  const isEnd = ref<boolean>(true);

  const page = ref(1);
  let request = 0;
  let retryReset = true;
  onScopeDispose(() => { request++; });
  const fetchFiles = async (reset: boolean) => {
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
    const endpoints = {
      root: `/api/files/list/${parentId()}`,
      favorites: `/api/files/favorites`,
      recent: `/api/files/recent`,
      trash: `/api/files/trash`,
    };
    try {
      const data = await $fetch<FilesFetchResponse>(
        endpoints[endpoint as keyof typeof endpoints] as string,
        {
          query: {
            page: requestedPage,
            sortBy: sortBy.value,
            order: order.value,
            ...filterQuery,
          },
        }
      );
      if (currentRequest !== request) return;
      if (!data?.data) throw new Error();
      page.value = requestedPage;
      const merged = reset ? data.data : [...files.value, ...data.data];
      files.value = dedupeFiles(merged, { keepSamePath: endpoint === "trash" });
      isEnd.value = !data.nextPage;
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
  const refresh = () => fetchFiles(true);
  watch(
    [sortBy, order, filters],
    () => {
      refresh();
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
    error,
    fetchFiles,
    onSort,
    onFilter,
    endpoint,
    refresh,
    retry: () => fetchFiles(retryReset),
  };
};
