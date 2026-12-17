<script setup lang="ts">
const props = defineProps<{
  file: IFile;
  loading: boolean;
  error: string;
}>();
const { t } = useI18n();
const name = ref<string>("duplicate-" + props.file.name);
const touched = ref(false);
const emit = defineEmits(["submit", "close"]);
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
    :title="$t('copy.title')"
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
      <UFormField :label="$t('rename.newName', { type: $t(`kinds.${fileKindKey(file.type)}`) })" :error="localError || undefined" class="w-full">
        <UInput v-model="name" class="w-full" @input="touched = true" />
      </UFormField>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="emit('close')">{{ $t("common.cancel") }}</UButton>
      <UButton
        :disabled="Boolean(localError)"
        @click="onSubmit"
        :loading="loading"
        color="primary"
        variant="solid"
        >{{ $t("copy.action") }}</UButton
      >
    </template>
  </UModal>
</template>
