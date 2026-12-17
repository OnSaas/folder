<script setup>
const { t } = useI18n();
const { data, status, error } = useFetch(
  `/api/files/folders/`
);
defineEmits(["select"]);
</script>
<template>
  <div class="max-h-48 overflow-y-auto">
    <p v-if="status === 'pending'" role="status" class="text-sm text-muted">{{ t("common.loading") }}</p>
    <p v-else-if="error" role="alert" class="text-sm text-error">{{ actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")) }}</p>
    <UTree
      v-else-if="data?.length"
      :items="data"
      @update:modelValue="$emit('select', $event)"
    />
    <p v-else-if="data" class="text-sm text-muted">{{ t("operations.noFolders") }}</p>
  </div>
</template>
