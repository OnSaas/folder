<script setup lang="ts">
defineProps<{
  file: IFile;
  loading: boolean;
  error: string;
}>();
const parent = ref<IFile | null>(null);
const emit = defineEmits(["submit", "close"]);
const onSelect = (folder: IFile) => {
  parent.value = folder;
};
const onMove = () => {
  if (!parent.value) return;
  emit("submit", parent.value.id);
};
</script>
<template>
  <UModal
    :title="$t('move.title', { name: file.name, type: $t(`kinds.${fileKindKey(file.type)}`) })"
  >
    <template #body>
      <UAlert
        v-if="error"
        :title="$t('common.error')"
        :description="error"
        color="error"
        variant="soft"
        icon="lucide:message-circle-warning"
        class="mb-4"
      />

      <UFormField :label="$t('move.selectFolder')">
        <FolderPicker @select="onSelect" />
      </UFormField>
      <UAlert
        v-if="parent"
        class="mt-4"
        :title="$t('move.action')"
        color="neutral"
        variant="subtle"
      >
        <template #description>
          <div class="flex justify-start items-center gap-2 max-sm:min-w-0 max-sm:flex-wrap max-sm:break-all">
            {{ file.path }}
            <Icon name="lucide:arrow-right" class="" />
            {{ parent.path + "/" + file.name }}
          </div>
        </template>
      </UAlert>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="emit('close')">{{ $t("common.cancel") }}</UButton>
      <UButton
        @click="onMove"
        :loading="loading"
        :disabled="!parent"
        color="primary"
        variant="solid"
        >{{ $t("move.action") }}</UButton
      >
    </template>
  </UModal>
</template>
