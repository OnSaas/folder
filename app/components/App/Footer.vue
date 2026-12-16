<script setup lang="ts">
const route = useRoute();
const { files } = useFiles();
const filesTick = useState("files-refresh-tick", () => 0);
const bumpFiles = () => {
  filesTick.value += 1;
};
const { selected, resetSelected } = useSelected();
const { t } = useI18n();
const { deleteFiles, deleting, restoreFiles, restoring, downloadFile, purgeFiles, purging } = useFileActions();
const { openMove } = useMove();
const { openCopy } = useCopy();
const onTrash = computed(() => route.path === "/trash");
const selectedFiles = computed(() =>
  selected.value
    .map((id) => files.value.find((file) => file.id === id))
    .filter((file): file is IFile => Boolean(file))
);
const menuFile = computed(() => (selectedFiles.value.length === 1 ? selectedFiles.value[0] : null));
const menuSource = computed(() => (onTrash.value ? null : menuFile.value));
const { items: menuItems, crossOpen, crossAction } = useFileActionsMenu(menuSource);
const menuOpen = useActiveMenu(useId());
watch([deleting, restoring, purging], (flags) => {
  if (flags.every((flag) => !flag)) resetSelected();
});
const menuPosition = useFileMenuPosition();
</script>
<template>
  <footer
    v-if="selected.length"
    class="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-3 max-sm:bottom-[calc(1rem_+_env(safe-area-inset-bottom))]"
  >
    <div class="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-default bg-elevated px-2 py-1 shadow-md max-sm:gap-0 max-sm:px-1">
      <span class="shrink-0 px-2 text-sm font-medium tabular-nums max-sm:px-1 max-sm:text-xs">{{
        $t("common.selected", { count: selected.length })
      }}</span>
      <UButton
        v-if="selected.length === 1 && !onTrash"
        icon="lucide:folder-input"
        size="sm"
        color="neutral"
        variant="ghost"
        :aria-label="$t('file.moveTo')"
        :label="$t('file.moveTo')"
        :ui="{ label: 'max-sm:hidden' }"
        class="shrink-0 max-sm:min-h-11 max-sm:min-w-11"
        @click="openMove(selectedFiles[0])"
      />
      <UButton
        v-if="selected.length === 1 && !onTrash"
        icon="lucide:download"
        size="sm"
        color="neutral"
        variant="ghost"
        :aria-label="$t('file.download')"
        :label="$t('file.download')"
        :ui="{ label: 'max-sm:hidden' }"
        :to="downloadFile(selected[0] as string)"
        target="_blank"
        class="shrink-0 max-sm:min-h-11 max-sm:min-w-11"
      />
      <UButton
        v-if="selected.length === 1 && !onTrash"
        icon="lucide:copy"
        size="sm"
        color="neutral"
        variant="ghost"
        :aria-label="$t('copy.action')"
        :label="$t('copy.action')"
        :ui="{ label: 'max-sm:hidden' }"
        class="shrink-0 max-sm:min-h-11 max-sm:min-w-11"
        @click="openCopy(selectedFiles[0])"
      />
      <UDropdownMenu v-if="menuSource" v-model:open="menuOpen" :items="menuItems" :content="menuPosition" :ui="{ content: 'z-50 max-h-(--reka-popper-available-height) max-w-(--reka-popper-available-width)' }">
        <UButton
          icon="lucide:ellipsis"
          size="sm"
          color="neutral"
          variant="ghost"
          class="min-h-11 min-w-11 shrink-0 sm:min-h-8 sm:min-w-8"
          :aria-label="t('file.more')"
        />
      </UDropdownMenu>
      <UButton
        v-if="onTrash"
        :loading="restoring"
        icon="lucide:undo-2"
        size="sm"
        color="neutral"
        variant="ghost"
        :aria-label="t('file.restore')"
        :label="t('file.restore')"
        :ui="{ label: 'max-sm:hidden' }"
        class="shrink-0 max-sm:min-h-11 max-sm:min-w-11"
        @click="restoreFiles(selected)"
      />
      <UButton
        v-if="onTrash"
        :loading="purging"
        icon="lucide:trash-2"
        size="sm"
        color="error"
        variant="ghost"
        :aria-label="t('file.deleteForever')"
        :label="t('file.deleteForever')"
        :ui="{ label: 'max-sm:hidden' }"
        class="shrink-0 max-sm:min-h-11 max-sm:min-w-11"
        @click="purgeFiles(selected)"
      />
      <UButton
        v-else
        :loading="deleting"
        icon="lucide:trash"
        size="sm"
        color="neutral"
        variant="ghost"
        :aria-label="t('file.moveToTrash')"
        :label="t('file.moveToTrash')"
        :ui="{ label: 'max-sm:hidden' }"
        class="shrink-0 max-sm:min-h-11 max-sm:min-w-11"
        @click="deleteFiles(selected)"
      />

      <UButton
        icon="lucide:x"
        size="sm"
        color="neutral"
        variant="ghost"
        class="min-h-11 min-w-11 shrink-0 sm:min-h-8 sm:min-w-8"
        :aria-label="t('file.clearSelection')"
        @click="resetSelected"
      />
    </div>
    <CrossStorageDialog
      v-if="crossOpen && menuSource"
      v-model:open="crossOpen"
      source="primary"
      :action="crossAction"
      :path="menuSource.path"
      @changed="bumpFiles"
    />
  </footer>
</template>
