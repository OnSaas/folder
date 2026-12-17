<script setup lang="ts">
const props = defineProps<{
  title?: string;
  endpoint?: string;
}>();
const route = useRoute();
const router = useRouter();
const { folder } = useFolder();
const { files, isEnd, loadMore, loading, error, onSort, onFilter, refresh, retry } = useFiles(
  props.endpoint
);
const { opened, limit } = usePreview();
const { selected, toggleSelected, selectRange, resetSelected } = useSelected();
const { openRename } = useRename();
const { deleteFiles, deleting, restoring, settingFavorite, purgeFiles, purging, emptyTrash } = useFileActions();
const view = useViewMode();
const filesTick = useState("files-refresh-tick", () => 0);
const { t } = useI18n();
const { rules } = useRetention();
const retentionByFolder = computed(() => new Map(rules.value.map(rule => [rule.folderId, rule])));

const inFolder = computed(() => {
  const id = route.params.id;
  if (Array.isArray(id)) return id.length > 0;
  return Boolean(id);
});

const heading = computed(() => {
  if (props.title) return props.title;
  if (inFolder.value) return folder.value?.name || "";
  return t("navigation.home");
});
const isList = computed(() => view.value === "list");
const trashBytes = computed(() =>
  files.value.reduce((sum, file) => sum + (Number(file.size) || 0), 0)
);
const emptyCopy = computed(() => {
  if (props.endpoint === "trash") return { icon: "lucide:trash-2", text: t("empty.trash") };
  if (props.endpoint === "recent") return { icon: "lucide:clock", text: t("empty.recent") };
  if (props.endpoint === "favorites") return { icon: "lucide:star", text: t("empty.favorites") };
  return { icon: "lucide:folder", text: t("empty.noFiles") };
});

function dayBucket(file: IFile): "today" | "yesterday" | "earlier" {
  const time = Date.parse(file.updatedAt || file.createdAt);
  if (!Number.isFinite(time)) return "earlier";
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  if (time >= today) return "today";
  if (time >= today - 86_400_000) return "yesterday";
  return "earlier";
}

const groups = computed(() => {
  const indexed = files.value.map((file, index) => ({ file, index }));
  if (props.endpoint !== "recent") return [{ key: "all", label: "", files: indexed }];
  const order = ["today", "yesterday", "earlier"] as const;
  return order
    .map((key) => ({
      key,
      label: t(`groups.${key}`),
      files: indexed.filter((entry) => dayBucket(entry.file) === key),
    }))
    .filter((group) => group.files.length);
});

const parentLink = computed(() => {
  if (props.endpoint || !inFolder.value || !folder.value) return null;
  return parentFromBreadcrumb(folder.value.breadcrumb, {
    label: t("navigation.home"),
    to: "/",
  });
});

watch(files, () => {
  if (files.value && files.value.length >= 0) {
    limit.value = 0;
  }
});
const onOpen = (file: IFile, index: number) => {
  if (file.type === "folder") {
    router.push(`/${file.id}`);
  } else {
    opened.value = index;
  }
};

const onDropInto = () => {
  refresh();
};

const onSelect = (file: IFile, index: number, event: MouseEvent) => {
  if (event.shiftKey) {
    selectRange(
      files.value.map((entry) => entry.id),
      index
    );
    return;
  }
  toggleSelected(file.id, index);
};

const selectedFiles = computed(() =>
  files.value.filter((file) => selected.value.includes(file.id))
);

defineShortcuts({
  meta_a: () => {
    if (selected.value.length === files.value.length) {
      resetSelected();
    } else {
      selected.value = files.value.map((file) => file.id);
    }
  },
  delete: () => {
    if (!selected.value.length) return;
    if (props.endpoint === "trash") purgeFiles(selected.value);
    else deleteFiles(selected.value);
  },
  backspace: () => {
    if (!selected.value.length) return;
    if (props.endpoint === "trash") purgeFiles(selected.value);
    else deleteFiles(selected.value);
  },
  meta_backspace: () => {
    if (!selected.value.length) return;
    if (props.endpoint === "trash") purgeFiles(selected.value);
    else deleteFiles(selected.value);
  },
  f2: () => {
    if (selected.value.length === 1) openRename(selectedFiles.value[0]);
  },
  enter: () => {
    if (selected.value.length === 1) {
      const index = files.value.findIndex((file) => file.id === selected.value[0]);
      if (index >= 0) onOpen(files.value[index], index);
    }
  },
});

watch([deleting, restoring, settingFavorite, purging], (flags) => {
  if (flags.every((flag) => !flag)) refresh();
});
watch(filesTick, () => refresh());
</script>
<template>
  <Title v-if="title">{{ title }}</Title>
  <Title v-else-if="folder">{{ folder.name }}</Title>
  <Title v-else>{{ folder?.name || "/" }}</Title>
  <FilePreview v-if="files" :files="files" />
  <AppMain :title="heading" :parent="parentLink">
    <template #actions>
      <div class="flex w-full min-w-0 flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
        <div class="flex min-w-0 items-center gap-2 sm:contents">
          <SortFiles v-if="!endpoint" @update="onSort" />
          <div class="ml-auto flex items-center gap-2 sm:contents">
            <Filter v-if="!endpoint" @update="onFilter" />
            <ToggleButton v-model="view" />
          </div>
        </div>
        <UButton
          v-if="endpoint === 'trash' && selected.length"
          color="error"
          variant="solid"
          icon="lucide:trash-2"
          class="h-9 justify-center sm:h-8"
          :disabled="purging"
          :loading="purging"
          @click="purgeFiles(selected)"
        >
          {{ t("file.deleteForever") }}
        </UButton>
        <UButton
          v-if="endpoint === 'trash'"
          color="error"
          variant="outline"
          icon="lucide:trash"
          class="h-9 justify-center sm:h-8 max-sm:h-11"
          :disabled="!files.length || purging"
          :loading="purging && !selected.length"
          @click="emptyTrash"
        >
          {{ t("file.emptyTrash") }}
        </UButton>
        <div v-if="!endpoint" class="grid grid-cols-2 gap-2 sm:contents">
          <NewFile />
          <Upload @success="refresh" />
        </div>
      </div>
    </template>
    <div
      v-if="endpoint === 'trash' && files.length"
      class="flex h-11 flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-default px-3 text-sm"
    >
      <span class="inline-flex items-center gap-1.5">
        <Icon name="lucide:files" class="size-4 text-muted" />
        <span class="font-medium tabular-nums">{{ files.length }}</span>
      </span>
      <span class="inline-flex items-center gap-1.5 text-muted">
        <Icon name="lucide:hard-drive" class="size-4" />
        <span class="tabular-nums">{{ formatBytes(trashBytes) }}</span>
      </span>
    </div>
    <div
      v-if="isList && files.length"
      class="hidden rounded-t-lg border border-b-0 border-default bg-muted sm:block"
    >
      <div class="flex w-full items-center gap-3 px-3 py-2 text-xs text-muted">
        <span class="min-w-0 flex-1 pl-11">{{ t("sort.name") }}</span>
        <span class="w-24 shrink-0">{{ t("file.size") }}</span>
        <span class="w-36 shrink-0">{{ t("sort.modified") }}</span>
        <span class="flex w-8 shrink-0 justify-center" :title="t('file.type')">
          <Icon name="lucide:shapes" class="size-3.5" />
          <span class="sr-only">{{ t("file.type") }}</span>
        </span>
        <span class="w-8 shrink-0" aria-hidden="true" />
      </div>
    </div>
    <p v-if="loading && files.length" role="status" class="text-sm text-muted">{{ t("common.loading") }}</p>
    <div v-if="error" class="flex flex-wrap items-center gap-2">
      <p role="alert" class="text-sm text-error">{{ error }}</p>
      <UButton size="sm" color="neutral" variant="outline" @click="retry">{{ t("operations.retry") }}</UButton>
    </div>
    <AppView
      :name="view"
      :class="isList && files.length ? 'sm:rounded-t-none sm:border-t-0' : ''"
      v-slot="{ dir }"
      :loading="loading && files.length === 0"
    >
      <template v-for="group in groups" :key="group.key">
        <h3
          v-if="group.label"
          class="col-span-full flex h-8 items-center gap-1.5 px-1 text-xs font-medium text-muted"
        >
          <Icon name="lucide:clock" class="size-3.5" />
          {{ group.label }}
        </h3>
        <DropTarget
          v-for="entry in group.files"
          :key="entry.file.id"
          :target-id="entry.file.type === 'folder' ? entry.file.id : ''"
          @dropped="onDropInto"
        >
          <File
            :dir="dir"
            :file="entry.file"
            :retention-rule="retentionByFolder.get(entry.file.id) ?? null"
            :selected="selected.includes(entry.file.id)"
            @select="(_id, event) => onSelect(entry.file, entry.index, event)"
            @open="onOpen(entry.file, entry.index)"
            @delete="refresh"
          />
        </DropTarget>
      </template>
    </AppView>
    <EmptyState v-if="!loading && !error && files.length === 0" :icon="emptyCopy.icon" :text="emptyCopy.text" />
    <UButton
      v-if="!isEnd && !error"
      :loading="loading"
      color="neutral"
      variant="outline"
      @click="loadMore"
      class="mx-auto max-w-48"
    >
      {{ $t("list.loadMore") }}
    </UButton>
  </AppMain>
</template>
