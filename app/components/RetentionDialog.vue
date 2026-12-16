<script setup lang="ts">
import { MAX_RETENTION_COUNT, validRetentionCount, type RetentionResult } from "~~/shared/utils/retention";

const props = defineProps<{ folder: { folderId: string; path: string } }>();
const { t } = useI18n();
const { rules, target, load, save, remove, preview, run } = useRetention();
const keep = ref<number | string>(10);
const enabled = ref(true);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const note = ref("");
const result = ref<RetentionResult>();
const executed = ref(false);
const rule = computed(() => rules.value.find(entry => entry.folderId === props.folder.folderId));
const dirty = computed(() => !rule.value || keep.value !== rule.value.keep || enabled.value !== rule.value.enabled);
const valid = computed(() => validRetentionCount(keep.value));

onMounted(async () => {
  try {
    await load();
    keep.value = rule.value?.keep ?? 10;
    enabled.value = rule.value?.enabled ?? true;
    loading.value = false;
  } catch {
    error.value = t("errors.generic");
  }
});
watch([keep, enabled], () => { result.value = undefined; note.value = ""; });

async function act(action: "save" | "preview" | "run" | "remove") {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  note.value = "";
  try {
    if (action === "save" && validRetentionCount(keep.value)) {
      await save(props.folder, keep.value, enabled.value);
      result.value = undefined;
      note.value = t("retention.saved");
    } else if (action === "preview" && validRetentionCount(keep.value)) {
      result.value = await preview(props.folder, keep.value);
      executed.value = false;
    } else if (action === "run" && !dirty.value && rule.value?.enabled) {
      const moved = await run(props.folder);
      if (moved) {
        result.value = moved;
        executed.value = true;
      }
    } else if (action === "remove" && await remove(props.folder.folderId)) {
      target.value = null;
    }
  } catch (failure: any) {
    error.value = failure?.data?.message || t("errors.generic");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UModal :open="true" :title="t('retention.title')" :description="t('retention.scope')"
    :ui="{ content: 'w-[calc(100%-2rem)] sm:max-w-lg', body: 'min-w-0', footer: 'flex-wrap' }"
    @update:open="!$event && (target = null)">
    <template #body>
      <div class="min-w-0 space-y-4">
        <p class="rounded-md bg-elevated px-3 py-2 text-sm font-medium break-all">/{{ folder.path }}</p>
        <p class="text-sm text-muted">{{ t('retention.order') }}</p>
        <template v-if="!loading">
          <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
            <UFormField :label="t('retention.keep')" :error="valid ? undefined : t('retention.invalidCount')">
              <UInput v-model.number="keep" type="number" min="1" :max="MAX_RETENTION_COUNT" step="1" class="w-28" />
            </UFormField>
            <USwitch v-model="enabled" :label="t('retention.enabled')" class="py-2" />
          </div>
          <p class="text-sm text-muted">{{ t('retention.triggers') }}</p>
          <p v-if="rule && !rule.available" class="text-sm text-error">{{ t('retention.unavailable') }}</p>
          <p v-else-if="rule && !rule.enabled" class="text-sm text-muted">{{ t('retention.disabled') }}</p>
        </template>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <p v-if="note" role="status" class="text-sm text-primary">{{ note }}</p>
        <RetentionResults v-if="result" :result="result" :executed="executed" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton color="primary" variant="solid" :disabled="loading || busy || !valid || !dirty" @click="act('save')">{{ t('retention.save') }}</UButton>
        <UButton type="button" color="neutral" variant="outline" :disabled="loading || busy || !valid || rule?.available === false" @click="act('preview')">{{ t('retention.preview') }}</UButton>
        <UButton type="button" color="neutral" variant="outline" :disabled="loading || busy || dirty || !rule?.enabled || !rule.available" @click="act('run')">{{ t('retention.run') }}</UButton>
        <UButton v-if="rule" type="button" color="error" variant="solid" :disabled="busy" @click="act('remove')">{{ t('retention.remove') }}</UButton>
      </div>
    </template>
  </UModal>
</template>
