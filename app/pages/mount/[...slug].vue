<script setup lang="ts">
const { t } = useI18n();
const {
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
} = useMountFiles();

const view = useCookie<string>("folder_view", { default: () => "grid" });
const dir = computed(() => (view.value === "list" || view.value === "table" ? "row" : "col"));
const mkdirOpen = ref(false);
const mkdirName = ref("");
const busy = ref(false);
const uploading = ref(false);
const selectedIds = ref<string[]>([]);
const toast = useToast();

watch([mountPath, restPath], () => {
  selectedIds.value = [];
});

const toggleSelected = (item: any) => {
  selectedIds.value = selectedIds.value.includes(item.id)
    ? selectedIds.value.filter((id) => id !== item.id)
    : [...selectedIds.value, item.id];
};

const parent = computed(() =>
  parentFromMountPath(
    mountPath.value,
    restPath.value,
    storage.value?.name || mountPath.value
  )
);

const open = (item: any) => {
  if (item.type === "folder") {
    navigateTo(`/mount/${mountPath.value}/${item.path}`);
  } else {
    window.open(`${api("/file")}?path=${encodeURIComponent(item.path)}`, "_blank");
  }
};

const mkdirTouched = ref(false);
const mkdirError = computed(() => {
  if (!mkdirTouched.value) return "";
  const issue = nameIssue(mkdirName.value, "folder");
  if (issue === "empty") return t("create.nameRequired");
  if (issue === "slash") return t("create.noSlash");
  return "";
});
const makeDir = async () => {
  mkdirTouched.value = true;
  if (mkdirError.value) return;
  busy.value = true;
  try {
    await $fetch(api("/mkdir"), { method: "POST", body: { path: joinPath(mkdirName.value.trim()) } });
    mkdirName.value = "";
    mkdirOpen.value = false;
    await refresh();
  } catch (e: any) {
    toast.add({ title: e?.data?.message || t("errors.generic"), color: "error" });
  } finally {
    busy.value = false;
  }
};

const onUpload = async (event: Event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  uploading.value = true;
  try {
    await $fetch(api("/upload/part"), {
      method: "POST",
      headers: {
        "x-object-path": joinPath(file.name),
        "content-type": file.type || "application/octet-stream",
      },
      body: file,
    });
    toast.add({ title: t("common.success"), color: "success" });
    await refresh();
  } catch (e: any) {
    toast.add({ title: e?.data?.message || t("errors.generic"), color: "error" });
  } finally {
    uploading.value = false;
    input.value = "";
  }
};
</script>
<template>
  <AppMain :title="displayName(storage?.name || mountPath)" :parent="parent" :badge="storage?.type">
    <template #actions>
      <div class="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
        <div class="flex min-w-0 items-center gap-2">
          <ToggleButton v-model="view" />
        </div>
        <div v-if="!readonly" class="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-initial">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            icon="lucide:folder-plus"
            class="h-9 flex-1 justify-center px-2.5 sm:h-8 sm:flex-initial"
            @click="mkdirOpen = true"
          >
            {{ t("settings.mkdir") }}
          </UButton>
          <label class="flex-1 sm:flex-initial">
            <span
              class="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-(--folder-primary) px-2.5 text-sm font-medium text-(--folder-primary-text) sm:h-8"
            >
              <Icon name="lucide:upload" class="size-4" />
              {{ t("settings.uploadHere") }}
            </span>
            <input type="file" class="hidden" :disabled="uploading" @change="onUpload" />
          </label>
        </div>
      </div>
    </template>
    <div class="flex flex-col gap-4">
      <p v-if="readonly" class="text-sm text-muted">{{ t("mount.readOnlyHint") }}</p>
      <p v-if="error" role="alert" class="text-sm break-all text-error">{{ error }}</p>
      <p v-if="loading" class="text-sm text-muted">{{ t("common.loading") }}</p>

      <div
        v-if="dir === 'row' && items.length"
        class="hidden rounded-t-lg border border-b-0 border-default bg-muted sm:block"
      >
        <div class="flex w-full items-center gap-3 px-3 py-2 text-xs text-muted">
          <span class="min-w-0 flex-1 pl-11">{{ t("sort.name") }}</span>
          <span class="w-24 shrink-0">{{ t("file.size") }}</span>
          <span class="w-36 shrink-0">{{ t("sort.modified") }}</span>
          <span class="w-24 shrink-0">{{ t("file.type") }}</span>
          <span class="w-8 shrink-0" aria-hidden="true" />
        </div>
      </div>
      <div
        v-if="items.length"
        :class="dir === 'row'
          ? 'flex flex-col divide-y divide-default overflow-hidden rounded-lg border border-default bg-elevated sm:rounded-t-none sm:border-t-0'
          : 'grid grid-cols-2 items-stretch gap-3 p-1 sm:grid-cols-3 xl:grid-cols-5'"
      >
        <MountFile
          v-for="item in items"
          :key="item.id"
          :item="item"
          :dir="dir"
          :mount-path="mountPath"
          :readonly="readonly"
          :selected="selectedIds.includes(item.id)"
          :multi-select="selectedIds.length > 0"
          @open="open"
          @select="toggleSelected"
          @changed="refresh"
        />
      </div>
      <div
        v-else-if="!loading"
        class="flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-default bg-elevated text-sm text-muted"
      >
        <Icon name="lucide:hard-drive" class="size-8" />
        <span>{{ t("empty.noFiles") }}</span>
      </div>

      <UButton v-if="cursor" color="neutral" variant="outline" class="mx-auto max-w-48" @click="loadMore">
        {{ t("list.loadMore") }}
      </UButton>
    </div>
  </AppMain>

  <div
    v-if="selectedIds.length"
    class="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-3"
  >
    <div class="pointer-events-auto flex max-w-full items-center gap-1 rounded-lg border border-default bg-elevated px-2 py-1 shadow-md">
      <span class="shrink-0 px-2 text-sm font-medium tabular-nums">
        {{ t("common.selected", { count: selectedIds.length }) }}
      </span>
      <UButton
        icon="lucide:x"
        size="sm"
        color="neutral"
        variant="ghost"
        class="min-h-11 min-w-11 shrink-0 sm:min-h-8 sm:min-w-8"
        :aria-label="t('file.clearSelection')"
        @click="selectedIds = []"
      />
    </div>
  </div>

  <UModal v-model:open="mkdirOpen" :title="t('settings.mkdir')">
    <template #body>
      <UFormField :error="mkdirError">
        <UInput v-model="mkdirName" :placeholder="t('settings.mkdir')" class="w-full" @input="mkdirTouched = true" />
      </UFormField>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" @click="mkdirOpen = false">{{ t("common.cancel") }}</UButton>
      <UButton color="primary" variant="solid" :loading="busy" :disabled="Boolean(mkdirError)" @click="makeDir">{{ t("common.submit") }}</UButton>
    </template>
  </UModal>
</template>
