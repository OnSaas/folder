<script setup lang="ts">
const { file, dir, selected } = defineProps<{
  file: IFile;
  dir: "row" | "col";
  selected: boolean;
}>();
const emit = defineEmits(["select", "open", "delete"]);
const { selected: selectedIds } = useSelected();
const { start, clear: clearDrag } = useDragDrop();
const { locale } = useI18n();
const menuOpen = useActiveMenu(useId());

const stamp = (value?: string) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale.value, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const when = computed(() => stamp(file.deletedAt || file.updatedAt));
const sizeLabel = computed(() => (file.type === "folder" || !file.size ? "" : formatBytes(file.size)));
const meta = computed(() => [sizeLabel.value, when.value].filter(Boolean).join(" · "));

const onCardClick = (event: MouseEvent) => {
  const action = fileClickAction({
    multiSelect: selectedIds.value.length > 0,
    deleted: Boolean(file.deletedAt),
  });
  if (action === "open") emit("open", file.id);
  else emit("select", file.id, event);
};

const onNameClick = (event: MouseEvent) => {
  emit("select", file.id, event);
};

const onDragStart = (event: DragEvent) => {
  if (file.deletedAt) return;
  const ids = selectedIds.value.includes(file.id) ? [...selectedIds.value] : [file.id];
  start(ids);
  event.dataTransfer?.setData("text/plain", file.id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
};
</script>
<template>
  <FileMenu :file="file" class="block h-full w-full min-w-0" @delete="emit('delete')" v-slot="{ items }">
    <div
      data-file-card
      :draggable="!file.deletedAt"
      :class="[
        'group w-full min-w-0 cursor-pointer overflow-hidden',
        file.deletedAt ? 'opacity-80' : '',
        dir === 'row'
          ? 'grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 sm:grid-cols-[minmax(0,1.5fr)_5.5rem_9rem_2.75rem] sm:px-3'
          : 'flex h-full flex-col rounded-lg border bg-elevated',
        dir === 'col' && (selected ? 'border-primary ring-1 ring-primary' : 'border-default hover:border-primary/60'),
        dir === 'row' && (selected ? 'bg-primary/10' : 'hover:bg-muted'),
      ]"
      @click.stop="onCardClick"
      @dragstart="onDragStart"
      @dragend="clearDrag"
    >
      <div :class="dir === 'col' ? 'contents' : 'flex min-w-0 items-center gap-2'">
        <div
          :class="[
            'relative shrink-0 overflow-hidden bg-muted',
            dir === 'row' ? 'size-8 rounded-md' : 'h-16 w-full',
          ]"
        >
          <Thumbnail :file="file" :layout="dir" />
        </div>
        <div :class="['flex min-w-0 items-center gap-2', dir === 'col' ? 'min-h-11 px-2.5 py-1.5' : 'min-w-0 flex-1']">
          <button
            type="button"
            data-file-name
            class="min-w-0 flex-1 text-left"
            :title="file.name"
            @click.stop="onNameClick($event)"
            @mousedown.stop
            @dblclick.stop
          >
            <span class="block truncate text-sm font-medium leading-5 text-highlighted">
              {{ file.name }}
            </span>
            <span
              v-if="dir === 'col'"
              class="block truncate text-xs leading-4 text-muted tabular-nums"
              :title="meta"
            >
              {{ meta }}
            </span>
          </button>
          <div class="flex shrink-0 items-center">
            <template v-if="!file.deletedAt">
              <Icon v-if="file.sharedCount" name="lucide:users" class="size-4 text-muted" />
              <VisibilityIcon :visibility="file.visibility" />
            </template>
            <UDropdownMenu
              v-if="dir === 'col'"
              v-model:open="menuOpen"
              :items="items"
              :content="{ align: 'end', collisionPadding: { top: 88, bottom: 96 } }"
              :ui="{ content: 'z-50' }"
            >
              <UButton
                icon="lucide:ellipsis"
                size="sm"
                color="neutral"
                variant="ghost"
                data-file-menu
                :aria-label="$t('file.more')"
                class="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
                @click.stop
                @mousedown.stop
                @dblclick.stop
              />
            </UDropdownMenu>
          </div>
        </div>
      </div>
      <template v-if="dir === 'row'">
        <span class="hidden truncate text-xs text-muted tabular-nums sm:block">{{ sizeLabel || "—" }}</span>
        <span class="hidden truncate text-xs text-muted tabular-nums sm:block" :title="when">{{ when || "—" }}</span>
        <UDropdownMenu
          v-model:open="menuOpen"
          :items="items"
          :content="{ align: 'end', collisionPadding: { top: 88, bottom: 96 } }"
          :ui="{ content: 'z-50' }"
        >
          <UButton
            icon="lucide:ellipsis"
            size="sm"
            color="neutral"
            variant="ghost"
            data-file-menu
            :aria-label="$t('file.more')"
            class="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
            @click.stop
            @mousedown.stop
            @dblclick.stop
          />
        </UDropdownMenu>
      </template>
    </div>
  </FileMenu>
</template>
