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
const toast = useToast();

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
  <AppMain :title="storage?.name || mountPath" :parent="parent" :badge="storage?.type">
    <template #actions>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <ToggleButton v-model="view" />
        <template v-if="!readonly">
          <UButton size="sm" color="neutral" variant="outline" icon="lucide:folder-plus" @click="mkdirOpen = true">
            {{ t("settings.mkdir") }}
          </UButton>
          <label>
            <span
              class="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md bg-(--folder-primary) px-2.5 text-sm font-medium text-(--folder-primary-text)"
            >
              <Icon name="lucide:upload" class="size-4" />
              {{ t("settings.uploadHere") }}
            </span>
            <input type="file" class="hidden" :disabled="uploading" @change="onUpload" />
          </label>
        </template>
      </div>
    </template>
    <div class="flex flex-col gap-4">
      <p v-if="readonly" class="text-sm text-muted">{{ t("mount.readOnlyHint") }}</p>
      <p v-if="error" role="alert" class="text-sm break-all text-error">{{ error }}</p>
      <p v-if="loading" class="text-sm text-muted">{{ t("common.loading") }}</p>

      <div
        v-if="items.length"
        :class="dir === 'row'
          ? 'flex flex-col divide-y divide-default overflow-hidden rounded-lg border border-default bg-elevated'
          : 'grid grid-cols-2 items-stretch gap-3 sm:grid-cols-3 xl:grid-cols-5'"
      >
        <MountFile
          v-for="item in items"
          :key="item.id"
          :item="item"
          :dir="dir"
          :mount-path="mountPath"
          :readonly="readonly"
          @open="open"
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

      <UButton v-if="cursor" class="mx-auto max-w-48" @click="loadMore">
        {{ t("list.loadMore") }}
      </UButton>
    </div>
  </AppMain>

  <UModal v-model:open="mkdirOpen" :title="t('settings.mkdir')">
    <template #body>
      <UFormField :error="mkdirError">
        <UInput v-model="mkdirName" :placeholder="t('settings.mkdir')" class="w-full" @input="mkdirTouched = true" />
      </UFormField>
    </template>
    <template #footer>
      <UButton variant="ghost" @click="mkdirOpen = false">{{ t("common.cancel") }}</UButton>
      <UButton :loading="busy" :disabled="Boolean(mkdirError)" @click="makeDir">{{ t("common.submit") }}</UButton>
    </template>
  </UModal>
</template>
