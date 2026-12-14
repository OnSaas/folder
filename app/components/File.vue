<script setup lang="ts">
import { formatTimeAgo } from "@vueuse/core";
const { file, dir, selected } = defineProps<{
  file: IFile;
  dir: "row" | "col";
  selected: boolean;
}>();
const emit = defineEmits(["select", "open", "delete"]);
const { selected: selectedIds } = useSelected();
const { start, clear: clearDrag } = useDragDrop();
const summary = computed(() => {
  let text = file.type;
  if (file.size) text += " / " + formatBytes(file.size as number);
  if (file.dimensions) text += " / " + file.dimensions;
  return text;
});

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
        'group flex w-full min-w-0 overflow-hidden shadow shadow-neutral-400/20 dark:shadow-neutral-800/20',
        file.deletedAt ? 'opacity-80' : '',
        dir === 'row' ? 'h-24 flex-row' : 'flex-col',
      ]"
      @click.stop="emit('select', file.id, $event)"
      @dblclick="!file.deletedAt && emit('open', file.id)"
      @dragstart="onDragStart"
      @dragend="clearDrag"
    >
      <div
        :class="[
          'relative shrink-0 overflow-hidden',
          selected
            ? 'bg-primary-100 dark:bg-primary-800'
            : 'bg-neutral-50 group-hover:bg-neutral-100 dark:bg-neutral-800 dark:group-hover:bg-neutral-700',
          dir === 'row' ? 'size-24' : 'aspect-square w-full',
        ]"
      >
        <Thumbnail :file="file" :layout="dir" />
      </div>
      <div
        :class="[
          'flex min-w-0 shrink-0 items-center gap-2 overflow-hidden',
          dir === 'row' ? 'h-24 flex-1 px-4' : 'h-16 w-full px-3',
          selected
            ? 'bg-primary-500 text-white'
            : 'bg-white group-hover:bg-neutral-50 dark:bg-neutral-950 dark:group-hover:bg-neutral-900 text-neutral-700 dark:text-neutral-200',
        ]"
      >
        <div class="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
          <div class="h-5 truncate text-sm font-semibold leading-5" :title="file.name">
            {{ file.name }}
          </div>
          <div class="flex h-4 min-w-0 items-center gap-2 text-xs uppercase leading-4 opacity-70">
            <span class="min-w-0 flex-1 truncate" :title="summary">{{ summary }}</span>
            <span v-if="file.deletedAt" class="shrink-0 normal-case">
              {{ formatTimeAgo(new Date(file.deletedAt)) }}
            </span>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <template v-if="!file.deletedAt">
            <Icon
              v-if="file.sharedCount"
              name="lucide:users"
              class="size-4 opacity-70"
            />
            <VisibilityIcon :visibility="file.visibility" />
          </template>
          <UDropdownMenu
            :items="items"
            :content="{ align: 'end', collisionPadding: { top: 88, bottom: 96 } }"
            :ui="{ content: 'z-50' }"
          >
            <UButton
              icon="lucide:ellipsis"
              size="xs"
              color="neutral"
              variant="ghost"
              data-file-menu
              :aria-label="$t('file.more')"
              :class="selected ? 'text-white hover:bg-white/15' : ''"
              @click.stop
              @mousedown.stop
              @dblclick.stop
            />
          </UDropdownMenu>
        </div>
      </div>
    </div>
  </FileMenu>
</template>
