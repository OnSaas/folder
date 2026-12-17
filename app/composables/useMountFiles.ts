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
  const storage = ref<any>(null);

  const segments = computed(() => mountSegments(route.params));
  const mountPath = computed(() => segments.value[0] || "");
  const restPath = computed(() => segments.value.slice(1).join("/"));

  const base = () => mountPath.value;
  const api = (suffix: string) => `/api/mounts/${base()}${suffix}`;

  const fetchList = async (reset = true) => {
    if (!reset && loading.value) return;
    const currentRequest = ++request;
    if (reset) {
      items.value = [];
      cursor.value = undefined;
    }
    loading.value = true;
    error.value = "";
    try {
      const res = await $fetch<{ items: MountItem[]; cursor?: string }>(api("/list"), {
        query: { path: restPath.value, cursor: cursor.value },
      });
      if (currentRequest !== request) return;
      if (reset) items.value = sortMountItems(res.items || []);
      else items.value = sortMountItems([...items.value, ...(res.items || [])]);
      cursor.value = res.cursor;
    } catch (e) {
      if (currentRequest === request) error.value = actionErrorMessage(e, t("mount.listFailed"), t("errors.serverBusy"));
    } finally {
      if (currentRequest === request) loading.value = false;
    }
  };

  const loadMore = () => {
    if (cursor.value) return fetchList(false);
  };

  const refresh = () => fetchList(true);

  watch([mountPath, restPath], () => refresh());
  onMounted(async () => {
    await refresh();
    try {
      const list = await $fetch<any[]>("/api/storages");
      storage.value = (list || []).find((item) => item.mountPath === base()) || null;
    } catch {
      storage.value = null;
    }
  });

  const readonly = computed(() => Boolean(storage.value?.readOnly));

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
