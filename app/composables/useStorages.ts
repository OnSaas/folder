const REFRESH_INTERVAL_MS = 60_000;

export function useStorages({ poll = false } = {}) {
  const fetchedAt = useState("storages-fetched-at", () => 0);
  const { data, error, status, execute } = useFetch("/api/storages", {
    key: "storages",
    immediate: false,
    server: false,
    watch: false,
  });
  const run = (options: { dedupe: "cancel" | "defer" }) => {
    fetchedAt.value = Date.now();
    void execute(options).then(() => {
      if (error.value) fetchedAt.value = 0;
    });
  };
  const refresh = () => {
    fetchedAt.value = Date.now();
    return execute({ dedupe: "cancel" }).then(() => {
      if (error.value) fetchedAt.value = 0;
    });
  };
  const refreshIfStale = () => {
    if (Date.now() - fetchedAt.value >= REFRESH_INTERVAL_MS) run({ dedupe: "defer" });
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => {
    refreshIfStale();
    if (poll) timer = setInterval(() => {
      if (document.visibilityState === "visible") refreshIfStale();
    }, REFRESH_INTERVAL_MS);
  });
  onScopeDispose(() => clearInterval(timer));
  return { data, error, refresh, pending: computed(() => status.value === "idle" || status.value === "pending") };
}
