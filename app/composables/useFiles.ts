export const useFiles = (endpoint: any = "root") => {
  const route = useRoute();
  const sortBy = ref("name");
  const order = ref("asc");
  const filters = ref<any>(null);
  const files = useState<IFile[]>("files", () => []);
  const loading = useState<boolean>("files-loading", () => false);
  const isEnd = ref<boolean>(true);

  const page = ref(1);
  const fetchFiles = async (reset: boolean) => {
    if (loading.value) return;
    loading.value = true;
    if (reset) {
      page.value = 1;
    }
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
      root: `/api/files/list/${route.params.id || "root"}`,
      favorites: `/api/files/favorites`,
      recent: `/api/files/recent`,
      trash: `/api/files/trash`,
    };
    try {
      const data = await $fetch<FilesFetchResponse>(
        endpoints[endpoint as keyof typeof endpoints] as string,
        {
          query: {
            page: page.value,
            sortBy: sortBy.value,
            order: order.value,
            ...filterQuery,
          },
        }
      );
      if (data?.data) {
        const incoming = data.data;
        const merged = page.value === 1 ? incoming : [...files.value, ...incoming];
        files.value = dedupeFiles(merged, { keepSamePath: endpoint === "trash" });
        isEnd.value = !data.nextPage;
      }
    } catch (err) {
      console.error("Error fetching files:", err);
    } finally {
      loading.value = false;
    }
  };
  const loadMore = () => {
    if (isEnd.value) return;
    page.value++;
    fetchFiles(false);
  };
  const refresh = async () => {
    const started = Date.now();
    while (loading.value && Date.now() - started < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    await fetchFiles(true);
  };
  watch(
    () => route.params.id,
    () => {
      refresh();
    }
  );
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
    fetchFiles,
    onSort,
    onFilter,
    endpoint,
    refresh,
  };
};
