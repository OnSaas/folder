<script setup lang="ts">
import { FILE_LIST_GRID } from "~/utils/file-list";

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

const view = useViewMode();
const dir = computed(() => viewModeDir(view.value));
const mkdirOpen = ref(false);
const mkdirName = ref("");
const busy = ref(false);
const uploading = ref(false);
const selectedIds = ref<string[]>([]);
const toast = useAppToast();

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
  if (busy.value) return;
  mkdirTouched.value = true;
  if (mkdirError.value) return;
  busy.value = true;
  try {
    await $fetch(api("/mkdir"), { method: "POST", body: { path: joinPath(mkdirName.value.trim()) } });
    mkdirName.value = "";
    mkdirOpen.value = false;
    toast.add({ title: t("feedback.folderCreated"), color: "success" });
    await refresh();
  } catch (e) {
    toast.add({ title: actionErrorMessage(e, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = false;
  }
};

const onUpload = async (event: Event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || uploading.value) return;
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
    toast.add({ title: t("mount.uploaded"), color: "success" });
    await refresh();
  } catch (e) {
    toast.add({ title: actionErrorMessage(e, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    uploading.value = false;
    input.value = "";
  }
};
</script>
<template>
  <AppMain :title="displayName(storage?.name || mountPath)" :parent="parent" :badge="readonly ? t('settings.readOnly') : undefined">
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
            class="h-[50px] flex-1 justify-center px-2.5 sm:h-8 sm:flex-initial [@media(pointer:coarse)]:min-h-[50px]!"
            @click="mkdirOpen = true"
          >
            {{ t("common.new") }}
          </UButton>
          <label class="flex-1 sm:flex-initial">
            <span
              class="inline-flex h-[50px] w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-(--folder-primary) px-2.5 text-sm font-medium text-(--folder-primary-text) sm:h-8 [@media(pointer:coarse)]:min-h-[50px]!"
            >
              <Icon :name="uploading ? 'lucide:loader-circle' : 'lucide:upload'" :class="{ 'animate-spin': uploading }" class="size-4" />
              {{ t(uploading ? "common.loading" : "settings.uploadHere") }}
            </span>
            <input type="file" class="hidden" :disabled="uploading" @change="onUpload" />
          </label>
        </div>
      </div>
    </template>
    <div class="flex flex-col gap-4">
      <div v-if="error" class="flex min-w-0 flex-wrap items-center gap-2">
        <p role="alert" class="min-w-0 flex-1 text-sm break-all text-error">{{ error }}</p>
        <UButton size="sm" color="neutral" variant="outline" :loading="loading" @click="refresh">{{ t("operations.retry") }}</UButton>
      </div>
      <FileSkeleton v-if="loading && !items.length" dir="row" />

      <div
        v-if="dir === 'row' && items.length"
        class="hidden rounded-t-lg border border-b-0 border-default bg-muted @min-[36rem]/content:block"
      >
        <div :class="[FILE_LIST_GRID, 'py-2 text-xs text-muted']">
          <span class="min-w-0 truncate pl-11 [@media(pointer:coarse)]:pl-14">{{ t("sort.name") }}</span>
          <span class="min-w-0 truncate">{{ t("file.size") }}</span>
          <span class="min-w-0 truncate">{{ t("sort.modified") }}</span>
          <span class="flex min-w-0 items-center justify-center" :title="t('file.type')">
            <Icon name="lucide:shapes" class="size-3.5" />
            <span class="sr-only">{{ t("file.type") }}</span>
          </span>
          <span aria-hidden="true" class="w-8 max-sm:w-11 [@media(pointer:coarse)]:w-11" />
        </div>
      </div>
      <AppView
        v-if="items.length"
        :name="view"
        :class="dir === 'row' ? '@min-[36rem]/content:rounded-t-none @min-[36rem]/content:border-t-0' : ''"
        :loading="false"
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
      </AppView>
      <EmptyState v-else-if="!loading && !error" icon="lucide:hard-drive" :text="t('empty.noFiles')" />

      <UButton v-if="cursor" :loading="loading" color="neutral" variant="outline" class="mx-auto max-w-48" @click="loadMore">
        {{ t("list.loadMore") }}
      </UButton>
    </div>
  </AppMain>

  <div
    v-if="selectedIds.length"
    class="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-3 max-sm:bottom-[calc(1rem_+_env(safe-area-inset-bottom))]"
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
      <UFormField :error="mkdirError || undefined">
        <UInput v-model="mkdirName" :placeholder="t('settings.mkdir')" class="w-full" @input="mkdirTouched = true" />
      </UFormField>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="mkdirOpen = false">{{ t("common.cancel") }}</UButton>
      <UButton color="primary" variant="solid" :loading="busy" :disabled="Boolean(mkdirError)" @click="makeDir">{{ t("common.submit") }}</UButton>
    </template>
  </UModal>
</template>
