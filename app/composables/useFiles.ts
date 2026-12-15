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
    if (reset) {
      page.value = 1;
      isEnd.value = true;
    }
    if (loading.value) return;
    loading.value = true;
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
      published: `/api/files/published`,
      recent: `/api/files/recent`,
      trash: `/api/files/trash`,
    };
    try {
      const { data } = await useFetch<FilesFetchResponse>(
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
      if (data.value && data.value.data) {
        const incoming = data.value.data;
        const merged = page.value === 1 ? incoming : [...files.value, ...incoming];
        files.value = dedupeFiles(merged, { keepSamePath: endpoint === "trash" });
        isEnd.value = !data.value.nextPage;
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
  watch(
    () => route.params.id,
    (newId, oldId) => {
      fetchFiles(true);
    }
  );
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
    fetchFiles,
    onSort,
    onFilter,
    endpoint,
    refresh: () => fetchFiles(true),
  };
};
