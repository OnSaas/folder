<script setup lang="ts">
const route = useRoute();
const { files, refresh } = useFiles();
const { selected, resetSelected } = useSelected();
const { deleteFiles, deleting, downloadFile } = useFileActions();
const { openMove } = useMove();
const { openCopy } = useCopy();
const selectedFiles = computed(() =>
  selected.value.map((id) => files.value.find((file) => file.id === id)!)
);
watch(deleting, (value) => {
  if (!value) {
    resetSelected();
    refresh();
  }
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
        v-if="selected.length === 1"
        icon="lucide:folder-input"
        :label="$t('file.moveTo')"
        class="shrink-0"
        @click="openMove(selectedFiles[0])"
      />
      <UButton
        v-if="selected.length === 1"
        icon="lucide:download"
        :label="$t('file.download')"
        :to="downloadFile(selected[0] as string)"
        target="_blank"
        class="shrink-0"
      />
      <UButton
        v-if="selected.length === 1"
        icon="lucide:copy"
        :label="$t('copy.action')"
        class="shrink-0"
        @click="openCopy(selectedFiles[0])"
      />
      <UButton
        :loading="deleting"
        icon="lucide:trash"
        :label="$t('common.delete')"
        class="shrink-0"
        @click="deleteFiles(selected)"
      />
      <UButton
        trailingIcon="lucide:x"
        class="shrink-0"
        @click="resetSelected"
      />
    </div>
  </footer>
</template>
