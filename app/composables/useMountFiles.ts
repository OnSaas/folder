import { sortMountItems } from "../utils/file-sort";

export type MountItem = {
  id: string;
  name: string;
  type: "folder" | "file";
  size?: number;
  updatedAt?: number;
  storageId: string;
  path: string;
};

export const useMountFiles = () => {
  const route = useRoute();
  const { t } = useI18n();
  const items = ref<MountItem[]>([]);
  const cursor = ref<string | undefined>();
  let request = 0;
  const loading = ref(false);
  const error = ref("");
  const { data: storages } = useStorages();
  const cache = useState<Record<string, { items: MountItem[]; cursor?: string }>>("mount-list-cache", () => ({}));
  onScopeDispose(() => { request++; });

  const segments = computed(() => mountSegments(route.params));
  const mountPath = computed(() => segments.value[0] || "");
  const restPath = computed(() => segments.value.slice(1).join("/"));

  const storage = computed(() => storages.value?.find(item => item.mountPath === mountPath.value));
  const base = () => mountPath.value;
  const api = (suffix: string) => `/api/mounts/${base()}${suffix}`;

  const fetchList = async (reset = true, keepVisible = false) => {
    if (!reset && loading.value) return;
    const currentRequest = ++request;
    const key = JSON.stringify([mountPath.value, restPath.value]);
    if (reset && !keepVisible) {
      items.value = cache.value[key]?.items ?? [];
      cursor.value = cache.value[key]?.cursor;
    }
    loading.value = true;
    error.value = "";
    try {
      const res = await $fetch<{ items: MountItem[]; cursor?: string }>(api("/list"), {
        query: { path: restPath.value, cursor: reset ? undefined : cursor.value },
      });
      if (currentRequest !== request) return;
      if (reset) items.value = sortMountItems(res.items || []);
      else items.value = sortMountItems([...items.value, ...(res.items || [])]);
      cursor.value = res.cursor;
      if (reset) rememberNavigationResult(cache.value, key, { items: items.value, cursor: res.cursor });
    } catch (e) {
      if (currentRequest === request) error.value = actionErrorMessage(e, t("mount.listFailed"), t("errors.serverBusy"));
    } finally {
      if (currentRequest === request) loading.value = false;
    }
  };

  const loadMore = () => {
    if (cursor.value) return fetchList(false);
  };

  const refresh = () => {
    cache.value = {};
    return fetchList(true, true);
  };

  watch([mountPath, restPath], () => fetchList());
  onMounted(() => fetchList());

  const readonly = computed(() => !storage.value || storage.value.readOnly);

  const joinPath = (name: string) => [restPath.value, name].filter(Boolean).join("/");

  return {
    items,
    loading,
    error,
    cursor,
    mountPath,
    restPath,
    storage,
    readonly,
    refresh,
    loadMore,
    joinPath,
    api,
  };
};
