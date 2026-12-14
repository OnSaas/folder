<script setup lang="ts">
const props = defineProps<{
  file: IFile;
  loading: boolean;
  error: string;
}>();
const { t } = useI18n();
const name = ref<string>(props.file.name);
const touched = ref(false);
const emit = defineEmits(["submit"]);
const localError = computed(() => {
  if (!touched.value) return "";
  const issue = nameIssue(name.value, "name");
  if (issue === "empty") return t("create.nameRequired");
  if (issue === "slash") return t("create.noSlash");
  return "";
});
const onSubmit = () => {
  touched.value = true;
  if (localError.value) return;
  emit("submit", name.value);
};
</script>
<template>
  <UModal
    :title="$t('rename.title', { name: file.name, type: file.type })"
    :description="$t('rename.description', { name: file.name })"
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
      <UFormField :label="$t('rename.newName', { type: file.type })" :error="localError" class="w-full">
        <UInput v-model="name" class="w-full" @input="touched = true" />
      </UFormField>
    </template>
    <template #footer>
      <UButton
        v-if="name && !localError"
        @click="onSubmit"
        :loading="loading"
        color="primary"
        variant="solid"
        >{{ $t("common.update") }}</UButton
      >
    </template>
  </UModal>
</template>
