<script setup lang="ts">
import type { RetentionResult, RetentionRule } from "~~/shared/utils/retention";

const { t } = useI18n();
const toast = useAppToast();
const { rules, target, load, save, remove, preview, run } = useRetention();
const busy = ref("");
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
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
  }
});

async function act(rule: RetentionRule, action: "toggle" | "preview" | "run" | "remove") {
  if (busy.value) return;
  busy.value = rule.folderId;
  error.value = "";
  try {
    if (action === "toggle") {
      await save(rule, rule.keep, !rule.enabled);
      toast.add({ title: t("retention.saved"), color: "success" });
    }
    if (action === "remove" && await remove(rule.folderId)) {
      feedback.value = undefined;
      toast.add({ title: t("feedback.retentionRemoved"), color: "success" });
    }
    if (action === "preview" || action === "run") {
      const result = await (action === "run" ? run(rule) : preview(rule));
      if (result) feedback.value = { id: rule.folderId, result, executed: action === "run" };
    }
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    busy.value = "";
  }
}

function rowActions(rule: RetentionRule) {
  return [
    { label: t("retention.preview"), disabled: !!busy.value || !rule.available, onSelect: () => { void act(rule, "preview"); } },
    { label: t("retention.run"), disabled: !!busy.value || !rule.available || !rule.enabled, onSelect: () => { void act(rule, "run"); } },
    { label: t("retention.edit"), disabled: !!busy.value || !rule.available, onSelect: () => { target.value = { folderId: rule.folderId, path: rule.path }; } },
    { label: t("retention.remove"), disabled: !!busy.value, onSelect: () => { void act(rule, "remove"); } },
  ];
}

function ruleLabel(rule: RetentionRule) {
  if (!rule.available) return unavailableMessage(rule);
  return t(rule.enabled ? "retention.enabled" : "operations.disabled");
}

</script>

<template>
  <section class="folder-panel min-w-0 space-y-4">
    <SectionTitle icon="lucide:history" :title="t('retention.title')" :count="loaded ? rules.length : undefined">
      <InfoHint :label="t('retention.title')">
        <p>{{ t("retention.scope") }}</p>
        <p>{{ t("retention.locations") }}</p>
      </InfoHint>
    </SectionTitle>
    <p v-if="!loaded && !error" role="status" class="text-sm text-muted">{{ t("common.loading") }}</p>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
    <EmptyState v-if="loaded && !rules.length" icon="lucide:history" :text="t('retention.empty')" />
    <ul v-if="loaded && rules.length" class="divide-y divide-default">
      <li v-for="rule in rules" :key="rule.folderId" class="flex min-h-14 min-w-0 items-center gap-2 px-3 py-1">
        <Icon name="lucide:folder" class="size-4 shrink-0 text-(--folder-accent)" />
        <StatusDot
          :label="ruleLabel(rule)"
          :tone="!rule.available ? 'error' : rule.enabled ? 'ok' : 'off'"
        />
        <span class="min-w-0 flex-1 wrap-anywhere text-sm font-medium" :title="rule.path ? '/' + rule.path : ruleLabel(rule)">
          {{ rule.path ? "/" + rule.path : ruleLabel(rule) }}
        </span>
        <UBadge size="sm" color="neutral" variant="subtle" :title="t('retention.keepSummary', { count: rule.keep })">{{ rule.keep }}</UBadge>
        <USwitch
          :model-value="rule.enabled"
          :aria-label="t('retention.enabled')"
          :loading="busy === rule.folderId"
          :disabled="!!busy || !rule.available"
          @update:model-value="act(rule, 'toggle')"
        />
        <AppDropdownMenu
          :items="rowActions(rule)"
        >
          <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" :loading="busy === rule.folderId" :disabled="!!busy" />
        </AppDropdownMenu>
      </li>
    </ul>
    <RetentionResults v-if="feedback" :result="feedback.result" :executed="feedback.executed" />
  </section>
</template>
