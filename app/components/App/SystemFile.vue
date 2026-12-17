<script setup lang="ts">
const route = useRoute();
const { t } = useI18n();
const router = useRouter();
const cache = useState<Record<string, IFile>>("file-location-cache", () => ({}));
const location = shallowRef<{ path: string; file?: IFile; error?: string }>();
const current = computed(() => location.value?.path === route.path ? location.value : undefined);

watch(() => route.path, async (routePath, _, onCleanup) => {
  const legacy = !routePath.startsWith("/file/");
  const path = routePath.slice(legacy ? 1 : "/file/".length).replace(/\/$/, "");
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  location.value = { path: routePath, file: cache.value[routePath] };
  try {
    const result = await $fetch<{ file?: IFile; redirect?: string }>("/api/files/location", {
      query: { path, ...(legacy ? { legacy: "1" } : {}) },
      signal: controller.signal,
    });
    if (controller.signal.aborted || router.currentRoute.value.path !== routePath) return;
    if (result.redirect && result.redirect !== routePath) {
      await router.replace({ path: result.redirect, query: route.query, hash: route.hash });
      return;
    }
    if (result.file) rememberNavigationResult(cache.value, routePath, result.file);
    location.value = { path: routePath, file: result.file };
  } catch (error) {
    if (controller.signal.aborted || router.currentRoute.value.path !== routePath) return;
    delete cache.value[routePath];
    location.value = { path: routePath, error: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")) };
  }
}, { immediate: true });
</script>

<template>
  <AppFiles v-if="current?.file?.type === 'folder'" :key="current.file.id" :folder="current.file" />
  <AppFile v-else-if="current?.file" :key="current.file.id" :file="current.file" />
  <AppMain v-else-if="current?.error" :title="$t('feedback.fileDetails')">
    <div class="flex flex-col items-center gap-3 py-10 text-center">
      <Icon name="lucide:file-warning" class="size-8 text-muted" />
      <p role="alert" class="text-sm text-error">{{ current.error }}</p>
      <UButton to="/" color="neutral" variant="outline" icon="lucide:home" class="max-sm:min-h-11">{{ t("navigation.home") }}</UButton>
    </div>
  </AppMain>
  <AppMain v-else :title="$t('feedback.fileDetails')">
    <FileSkeleton v-for="row in 4" :key="row" dir="row" />
  </AppMain>
</template>
