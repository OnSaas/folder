<script setup lang="ts">
import { systemFileUrl } from "~~/shared/utils/system-file-url";

const props = defineProps<{
  title?: string;
  endpoint?: string;
  folder?: IFile;
}>();
const router = useRouter();
const { files, isEnd, loadMore, loading, ready, error, onSort, onFilter, refresh, retry } = useFiles(
  props.endpoint, () => props.folder?.id ?? "root"
);
const { selected, toggleSelected, selectRange, resetSelected } = useSelected();
const { openRename } = useRename();
const { deleteFiles, deleting, restoring, settingFavorite, purgeFiles, purging, emptyTrash } = useFileActions();
const view = useViewMode();
const filesTick = useState("files-refresh-tick", () => 0);
const { t } = useI18n();
const { rules } = useRetention();
const retentionByFolder = computed(() => new Map(rules.value.map(rule => [rule.folderId, rule])));

const heading = computed(() => props.title || props.folder?.name || t("navigation.home"));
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

const ancestors = computed(() => props.folder
  ? systemAncestors(props.folder.path, t("navigation.home"))
  : undefined
);

const subtitle = computed(() => {
  if (typeof props.folder?.count === "number") return t("file.itemCount", { count: props.folder.count });
  if (ready.value && isEnd.value) return t("file.itemCount", { count: files.value.length });
  return undefined;
});

const onOpen = (file: IFile) => {
  if (!file.deletedAt) router.push(systemFileUrl(file.path));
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
      if (index >= 0) onOpen(files.value[index]);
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
  <AppMain :title="heading" :ancestors="ancestors" :subtitle="subtitle ?? ''">
    <template #actions>
      <AppFilesToolbar>
        <template #leading>
          <SortFiles v-if="!endpoint" @update="onSort" />
        </template>
        <template #view>
          <Filter v-if="!endpoint" @update="onFilter" />
          <ToggleButton v-model="view" />
        </template>
        <UButton
          v-if="endpoint === 'trash' && selected.length"
          data-toolbar-control="delete-forever"
          color="error"
          variant="solid"
          icon="lucide:trash-2"
          class="folder-toolbar-control justify-center"
          :disabled="purging"
          :loading="purging"
          @click="purgeFiles(selected)"
        >
          {{ t("file.deleteForever") }}
        </UButton>
        <UButton
          v-if="endpoint === 'trash'"
          data-toolbar-control="empty-trash"
          color="error"
          variant="outline"
          icon="lucide:trash"
          class="folder-toolbar-control justify-center"
          :disabled="!files.length || purging"
          :loading="purging && !selected.length"
          @click="emptyTrash"
        >
          {{ t("file.emptyTrash") }}
        </UButton>
        <template v-if="!endpoint" #create>
          <NewFile :folder="folder" />
          <Upload :folder="folder" @success="refresh" />
        </template>
      </AppFilesToolbar>
    </template>
    <div
      v-if="endpoint === 'trash' && (files.length || (loading && !ready))"
      class="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-default px-3 py-1 text-sm"
    >
      <USkeleton v-if="loading && !ready" class="h-4 w-24" />
      <template v-else>
        <span class="inline-flex items-center gap-1.5">
          <Icon name="lucide:files" class="size-4 text-muted" />
          <span class="font-medium tabular-nums">{{ files.length }}</span>
        </span>
        <span class="inline-flex items-center gap-1.5 text-muted">
          <Icon name="lucide:hard-drive" class="size-4" />
          <span class="tabular-nums">{{ formatBytes(trashBytes) }}</span>
        </span>
      </template>
    </div>

    <div v-if="error" class="flex flex-wrap items-center gap-2">
      <p role="alert" class="text-sm text-error">{{ error }}</p>
      <UButton size="sm" color="neutral" variant="outline" @click="retry">{{ t("operations.retry") }}</UButton>
    </div>
    <AppView
      v-if="files.length || (loading && !ready)"
      :name="view"
      v-slot="{ dir }"
      :loading="loading && !ready"
    >
      <div v-if="endpoint === 'recent' && loading && !ready" aria-hidden="true" class="col-span-full flex min-h-9 items-center px-3">
        <USkeleton class="h-4 w-24" />
      </div>
      <template v-for="group in groups" :key="group.key">
        <h3
          v-if="group.label"
          class="col-span-full flex min-h-9 items-center gap-2 px-3 text-xs font-medium text-muted"
        >
          <Icon name="lucide:clock" class="size-3.5" />
          {{ group.label }}
          <UBadge size="sm" color="neutral" variant="subtle">{{ group.files.length }}</UBadge>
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
            @open="onOpen(entry.file)"
            @delete="refresh"
          />
        </DropTarget>
      </template>
    </AppView>
    <EmptyState v-if="(!loading || ready) && !error && files.length === 0" :icon="emptyCopy.icon" :text="emptyCopy.text" />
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
