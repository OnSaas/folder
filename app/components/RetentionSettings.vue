<script setup lang="ts">
import type { RetentionResult, RetentionRule } from "~~/shared/utils/retention";

const { t } = useI18n();
const { rules, target, load, save, remove, preview, run } = useRetention();
const busy = ref(false);
const error = ref("");
const loaded = ref(false);
const feedback = ref<{ id: string; result: RetentionResult; executed: boolean }>();

function unavailableMessage(rule: RetentionRule) {
  if (rule.unavailableReason === "trashed") return t("retention.folderInTrash");
  if (rule.unavailableReason === "missing") return t("retention.folderMissing");
  return t("retention.unavailable");
}

onMounted(async () => {
  try {
    await load();
    loaded.value = true;
  } catch {
    error.value = t("errors.generic");
  }
});

async function act(rule: RetentionRule, action: "toggle" | "preview" | "run" | "remove") {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (action === "toggle") await save(rule, rule.keep, !rule.enabled);
    if (action === "remove" && await remove(rule.folderId)) feedback.value = undefined;
    if (action === "preview" || action === "run") {
      const result = await (action === "run" ? run(rule) : preview(rule));
      if (result) feedback.value = { id: rule.folderId, result, executed: action === "run" };
    }
  } catch (failure: any) {
    error.value = failure?.data?.message || t("errors.generic");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="min-w-0 space-y-4">
    <h2 class="text-base font-medium">{{ t('retention.title') }}</h2>
    <p class="text-sm text-muted">{{ t('retention.scope') }}</p>
    <p class="text-sm text-muted">{{ t('retention.locations') }}</p>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
    <p v-if="loaded && !rules.length" class="rounded-lg border border-default p-4 text-sm text-muted">{{ t('retention.empty') }}</p>
    <ul v-if="loaded && rules.length" class="divide-y divide-default rounded-lg border border-default">
      <li v-for="rule in rules" :key="rule.folderId" class="min-w-0 space-y-3 p-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="text-sm font-medium break-all">{{ rule.path ? '/' + rule.path : unavailableMessage(rule) }}</p>
            <p class="mt-1 text-sm text-muted">{{ t('retention.keepSummary', { count: rule.keep }) }}</p>
          </div>
          <USwitch :model-value="rule.enabled" :label="t('retention.enabled')" :disabled="busy || !rule.available" @update:model-value="act(rule, 'toggle')" />
        </div>
        <p v-if="!rule.available && rule.path" class="text-sm text-muted">{{ unavailableMessage(rule) }}</p>
        <p v-if="rule.available && !rule.enabled" class="text-sm text-muted">{{ t('retention.disabled') }}</p>
        <div class="flex flex-wrap gap-2">
          <UButton size="sm" color="neutral" variant="outline" :disabled="busy || !rule.available" @click="act(rule, 'preview')">{{ t('retention.preview') }}</UButton>
          <UButton size="sm" color="neutral" variant="outline" :disabled="busy || !rule.available || !rule.enabled" @click="act(rule, 'run')">{{ t('retention.run') }}</UButton>
          <UButton size="sm" color="neutral" variant="ghost" :disabled="busy || !rule.available" @click="target = { folderId: rule.folderId, path: rule.path }">{{ t('retention.edit') }}</UButton>
          <UButton size="sm" color="error" variant="ghost" :disabled="busy" @click="act(rule, 'remove')">{{ t('retention.remove') }}</UButton>
        </div>
        <RetentionResults v-if="feedback?.id === rule.folderId" :result="feedback.result" :executed="feedback.executed" />
      </li>
    </ul>
  </section>
</template>
