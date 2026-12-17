<script setup lang="ts">
import { MAX_RETENTION_COUNT, validRetentionCount, type RetentionResult, type RetentionRule } from "~~/shared/utils/retention";

const props = defineProps<{ folder: { folderId: string; path: string } }>();
const { t } = useI18n();
const toast = useAppToast();
const { rules, target, load, save, remove, preview, run } = useRetention();
const keep = ref<number | string>(10);
const enabled = ref(true);
const loading = ref(true);
const busy = ref<"save" | "preview" | "run" | "remove">();
const loaded = ref(false);
const error = ref("");
const result = ref<RetentionResult>();
const executed = ref(false);
const rule = computed(() => rules.value.find(entry => entry.folderId === props.folder.folderId));
function unavailableMessage(entry: RetentionRule) {
  if (entry.unavailableReason === "trashed") return t("retention.folderInTrash");
  if (entry.unavailableReason === "missing") return t("retention.folderMissing");
  return t("retention.unavailable");
}
const dirty = computed(() => !rule.value || keep.value !== rule.value.keep || enabled.value !== rule.value.enabled);
const valid = computed(() => validRetentionCount(keep.value));

onMounted(async () => {
  try {
    await load();
    keep.value = rule.value?.keep ?? 10;
    enabled.value = rule.value?.enabled ?? true;
    loaded.value = true;
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
  } finally {
    loading.value = false;
  }
});
watch([keep, enabled], () => { result.value = undefined; });

async function act(action: "save" | "preview" | "run" | "remove") {
  if (!loaded.value || busy.value) return;
  busy.value = action;
  error.value = "";
  try {
    if (action === "save" && validRetentionCount(keep.value)) {
      await save(props.folder, keep.value, enabled.value);
      result.value = undefined;
      toast.add({ title: t("retention.saved"), color: "success" });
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
      toast.add({ title: t("feedback.retentionRemoved"), color: "success" });
    }
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    busy.value = undefined;
  }
}
</script>

<template>
  <UModal :open="true" :title="t('retention.title')"
    :ui="{ content: 'w-[calc(100%-2rem)] sm:max-w-lg', body: 'min-w-0', footer: 'flex-wrap' }"
    @update:open="!$event && (target = null)">
    <template #body>
      <div class="min-w-0 space-y-4">
        <p class="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Icon name="lucide:folder" class="size-4 shrink-0 text-(--folder-accent)" />
          <span class="min-w-0 break-all">/{{ folder.path }}</span>
        </p>
        <p v-if="loading" role="status">{{ t("common.loading") }}</p>
        <template v-if="loaded">
          <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
            <UFormField :label="t('retention.keep')" :error="valid ? undefined : t('retention.invalidCount')">
              <template #hint>
                <InfoHint :label="t('retention.keep')">
                  <p>{{ t("retention.scope") }}</p>
                  <p>{{ t("retention.order") }}</p>
                  <p>{{ t("retention.triggers") }}</p>
                </InfoHint>
              </template>
              <UInput v-model.number="keep" type="number" min="1" :max="MAX_RETENTION_COUNT" step="1" class="w-28" />
            </UFormField>
            <div class="flex h-9 items-center gap-2">
              <span class="text-sm">{{ t("retention.enabled") }}</span>
              <USwitch v-model="enabled" :aria-label="t('retention.enabled')" />
            </div>
          </div>
          <p v-if="rule && !rule.available" class="text-sm text-error">{{ unavailableMessage(rule) }}</p>
        </template>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <RetentionResults v-if="result" :result="result" :executed="executed" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton color="primary" variant="solid" :disabled="!loaded || !!busy || !valid || !dirty" :loading="busy === 'save'" @click="act('save')">{{ t('retention.save') }}</UButton>
        <UButton type="button" color="neutral" variant="outline" :disabled="!loaded || !!busy || !valid || rule?.available === false" :loading="busy === 'preview'" @click="act('preview')">{{ t('retention.preview') }}</UButton>
        <UButton type="button" color="neutral" variant="outline" :disabled="!loaded || !!busy || dirty || !rule?.enabled || !rule.available" :loading="busy === 'run'" @click="act('run')">{{ t('retention.run') }}</UButton>
        <UButton v-if="rule" type="button" color="error" variant="solid" :disabled="!loaded || !!busy" :loading="busy === 'remove'" @click="act('remove')">{{ t('retention.remove') }}</UButton>
      </div>
    </template>
  </UModal>
</template>
