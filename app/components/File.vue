<script setup lang="ts">
import type { RetentionRule } from "~~/shared/utils/retention";
import { FILE_LIST_GRID } from "~/utils/file-list";

const { file, dir, selected, retentionRule } = defineProps<{
  file: IFile;
  dir: "row" | "col";
  selected: boolean;
  retentionRule: RetentionRule | null;
}>();
const emit = defineEmits<{
  select: [id: string, event: MouseEvent];
  open: [id: string];
  delete: [];
}>();
const { selected: selectedIds } = useSelected();
const { start, clear: clearDrag } = useDragDrop();
const { locale, t } = useI18n();
const retentionLabel = computed(() => {
  if (file.type !== "folder" || file.deletedAt || !retentionRule) return undefined;
  return t(retentionRule.enabled ? "retention.badge" : "retention.badgeDisabled", {
    count: retentionRule.keep,
  });
});

const when = computed(() => formatRelative(file.deletedAt || file.updatedAt, t, locale.value));
const kindIcon = computed(() => {
  const icons = fileIcons as Record<string, string>;
  return icons[fileKindKey(file.type)] || icons.default;
});
const sizeLabel = computed(() =>
  folderSizeText(file, formatBytes, (count) => t("file.itemCount", { count }))
);
const typeLabel = computed(() => t(`kinds.${fileKindKey(file.type)}`));
const meta = computed(() => [sizeLabel.value, when.value].filter((part) => part && part !== "—").join(" · "));

const onCardClick = (event: MouseEvent) => {
  const action = resolveFileClick(event.target, {
    dir,
    multiSelect: selectedIds.value.length > 0,
    deleted: Boolean(file.deletedAt),
    shift: event.shiftKey,
  });
  if (action === "ignore") return;
  if (action === "open") emit("open", file.id);
  else emit("select", file.id, event);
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
  <FileMenu :file="file" class="block h-full w-full min-w-0" @delete="emit('delete')" v-slot="{ items, busy, blocked }">
    <div
      data-file-card
      :draggable="!file.deletedAt"
      :class="[
        'group isolate w-full min-w-0 cursor-pointer overflow-hidden',
        file.deletedAt ? 'opacity-80' : '',
        dir === 'row'
          ? [FILE_LIST_GRID, 'min-h-11']
          : 'relative flex h-full flex-col rounded-lg border bg-elevated',
        dir === 'col' && (selected ? 'border-primary ring-1 ring-primary' : 'border-default hover:border-accented'),
        dir === 'row' && (selected ? 'bg-primary/10' : 'hover:bg-muted'),
      ]"
      @click.stop="onCardClick"
      @dragstart="onDragStart"
      @dragend="clearDrag"
    >
      <div :class="dir === 'col' ? 'contents' : 'flex min-w-0 flex-1 items-center gap-2 sm:gap-3'">
        <div
          data-file-upper
          :class="[
            'relative shrink-0 overflow-hidden bg-muted',
            dir === 'row' ? 'size-8 rounded-md max-sm:size-11 [@media(pointer:coarse)]:size-11' : 'h-16 w-full',
          ]"
        >
          <Thumbnail :file="file" :layout="dir" />
          <button
            type="button"
            data-file-select
            :aria-label="`${t(dir === 'col' ? 'file.open' : 'file.select')}: ${file.name}`"
            :aria-pressed="dir === 'col' ? undefined : selected"
            :title="retentionLabel"
            class="absolute inset-0 z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            @click.stop="onCardClick"
            @dblclick.stop
            @keydown.enter.stop
          />
          <span
            v-if="retentionLabel"
            data-retention-badge
            data-file-select
            role="img"
            :aria-label="retentionLabel"
            :title="retentionLabel"
            :class="[
              'absolute z-20 grid place-items-center rounded-sm ring-1 ring-(--ui-bg)',
              dir === 'row' ? 'right-0.5 bottom-0.5 size-3.5' : 'right-1 bottom-1 size-4.5',
              retentionRule?.enabled
                ? 'bg-(--folder-accent) text-neutral-950'
                : 'bg-neutral-200 text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200',
            ]"
          >
            <Icon name="lucide:history" :class="dir === 'row' ? 'size-2.5' : 'size-3'" aria-hidden="true" />
          </span>
        </div>
        <div data-file-lower :class="['flex min-w-0 items-center gap-2', dir === 'col' ? 'file-grid-caption min-h-11 px-2.5 py-1.5' : 'flex-1']">
          <button
            type="button"
            data-file-name
            class="min-w-0 flex-1 text-left max-sm:min-h-11"
            :title="file.name"
            :aria-label="dir === 'col' ? `${t(selected ? 'file.deselect' : 'file.select')}: ${file.name}` : undefined"
            :aria-pressed="dir === 'col' ? selected : undefined"
            @click.stop="onCardClick"
            @mousedown.stop
            @dblclick.stop
            @keydown.enter.stop
          >
            <span class="line-clamp-2 wrap-anywhere text-sm font-medium leading-5 text-highlighted">
              {{ file.name }}
            </span>
            <span
              v-if="dir === 'col' || dir === 'row'"
              :class="[
                'truncate text-xs leading-4 text-muted tabular-nums max-sm:whitespace-normal max-sm:break-words',
                dir === 'row' ? 'block @min-[36rem]/content:hidden' : 'block',
              ]"
              :title="meta"
            >
              {{ meta }}
            </span>
          </button>
          <FileMoreMenu v-if="dir === 'col'" :items="items" :busy="busy" :disabled="blocked" />
        </div>
      </div>
      <template v-if="dir === 'row'">
        <span class="hidden min-w-0 truncate text-xs text-muted tabular-nums @min-[36rem]/content:block">{{ sizeLabel }}</span>
        <span class="hidden min-w-0 truncate text-xs text-muted tabular-nums @min-[36rem]/content:block" :title="when">{{ when || "—" }}</span>
        <span class="hidden min-w-0 items-center justify-center @min-[36rem]/content:flex" :title="typeLabel">
          <Icon :name="kindIcon" class="size-4" />
        </span>
        <FileMoreMenu :items="items" :busy="busy" :disabled="blocked" />
      </template>
    </div>
  </FileMenu>
</template>
