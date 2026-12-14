<script setup lang="ts">
const route = useRoute();
const { files } = useFiles();
const filesTick = useState("files-refresh-tick", () => 0);
const bumpFiles = () => {
  filesTick.value += 1;
};
const { selected, resetSelected } = useSelected();
const { t } = useI18n();
const { deleteFiles, deleting, restoreFiles, restoring, downloadFile } = useFileActions();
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
watch([deleting, restoring], (flags) => {
  if (flags.every((flag) => !flag)) resetSelected();
});
</script>
<template>
  <footer
    class="px-4 sm:px-18 bg-white dark:bg-neutral-950 fixed bottom-0 left-0 right-0 z-10 border-t border-neutral-200 dark:border-neutral-700/50"
  >
    <div
      v-if="selected.length"
      class="flex flex-wrap items-center justify-end gap-1 border-b border-neutral-200 dark:border-neutral-700/50 p-1"
    >
      <label class="shrink-0 whitespace-nowrap px-2 text-sm font-medium">{{
        $t("common.selected", { count: selected.length })
      }}</label>
      <UButton
        v-if="selected.length === 1 && !onTrash"
        icon="lucide:folder-input"
        :label="$t('file.moveTo')"
        class="shrink-0"
        @click="openMove(selectedFiles[0])"
      />
      <UButton
        v-if="selected.length === 1 && !onTrash"
        icon="lucide:download"
        :label="$t('file.download')"
        :to="downloadFile(selected[0] as string)"
        target="_blank"
        class="shrink-0"
      />
      <UButton
        v-if="selected.length === 1 && !onTrash"
        icon="lucide:copy"
        :label="$t('copy.action')"
        class="shrink-0"
        @click="openCopy(selectedFiles[0])"
      />
      <UDropdownMenu v-if="menuSource" :items="menuItems" :ui="{ content: 'z-50' }">
        <UButton
          icon="lucide:ellipsis"
          color="neutral"
          variant="ghost"
          class="shrink-0"
          :aria-label="t('file.more')"
        />
      </UDropdownMenu>
      <UButton
        v-if="onTrash"
        :loading="restoring"
        icon="lucide:undo-2"
        :label="t('file.restore')"
        class="shrink-0"
        @click="restoreFiles(selected)"
      />
      <UButton
        v-else
        :loading="deleting"
        icon="lucide:trash"
        :label="t('file.moveToTrash')"
        class="shrink-0"
        @click="deleteFiles(selected)"
      />
      <UButton
        trailingIcon="lucide:x"
        class="shrink-0"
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
