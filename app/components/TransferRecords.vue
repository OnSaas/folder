<script setup lang="ts">
const { t, locale } = useI18n();
const toast = useAppToast();
const { data: runs, refresh: refreshRuns, error: runError } = await useFetch("/api/transfers");
const { data: activity, refresh: refreshActivity, error: activityError } = await useFetch("/api/transfers/activity");
const tab = ref("transfers");
const tabs = computed(() => [
  { label: t("operations.transferTab"), value: "transfers" },
  { label: t("operations.activity"), value: "activity" },
]);
const busy = ref("");
const formatWhen = (value: number) => formatRelative(value, t, locale.value) || "—";
const active = (status: string) => status === "running" || status === "queued";
const eventIcons: Record<string, string> = {
  put: "lucide:upload",
  mkdir: "lucide:folder-plus",
  delete: "lucide:trash",
  move: "lucide:folder-input",
  copy: "lucide:copy",
  rename: "lucide:pencil",
};
const recordTone = (status: string): "ok" | "run" | "error" | "off" =>
  active(status) ? "run" : status === "success" ? "ok" : status === "cancelled" || status === "paused" ? "off" : "error";
const recordLabel = (run: NonNullable<typeof runs.value>[number]) => {
  const base = t(`operations.status.${run.status}`);
  if (active(run.status) && !run.canStop) return `${base} · ${t("operations.controlUnavailable")}`;
  return base;
};
const progressValue = (run: NonNullable<typeof runs.value>[number]) => {
  if (run.trigger !== "immediate") return undefined;
  const total = Number(run.stats?.scanned || 0);
  if (!total) return undefined;
  return Math.min(100, Math.round((Number(run.stats.copied || 0) / total) * 100));
};
const retryable = (status: string) => ["failed", "partial", "paused", "cancelled"].includes(status);
const refreshing = ref(false);
async function refresh() {
  if (refreshing.value || busy.value) return;
  refreshing.value = true;
  try {
    await Promise.all([refreshRuns(), refreshActivity()]);
  } finally {
    refreshing.value = false;
  }
}
let timer: ReturnType<typeof setInterval>;
onMounted(() => { timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000); });
onBeforeUnmount(() => clearInterval(timer));

async function operate(run: NonNullable<typeof runs.value>[number], operation: "pause" | "cancel" | "retry") {
  if (busy.value) return;
  busy.value = run.id;
  try {
    if (operation === "retry") {
      const result = await $fetch(`/api/sync/jobs/${run.jobId}/run`, { method: "POST", body: { retry: true } });
      toast.add({ title: t(result.skipped ? "operations.runSkipped" : "settings.syncRan"), color: result.skipped ? "neutral" : "success" });
    } else {
      await $fetch(`/api/transfers/${run.id}`, { method: "POST", body: { operation } });
      toast.add({ title: t(operation === "pause" ? "feedback.pauseRequested" : "feedback.cancelRequested"), color: "success" });
    }
    await refreshRuns();
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = "";
  }
}

function actions(run: NonNullable<typeof runs.value>[number]) {
  if (run.canStop && !run.stopRequested) return [
    ...(run.trigger !== "immediate" ? [{ label: t("operations.pause"), onSelect: () => operate(run, "pause") }] : []),
    { label: t("operations.cancel"), onSelect: () => operate(run, "cancel") },
  ];
  if (run.trigger !== "immediate" && retryable(run.status) && runs.value?.find(entry => entry.jobId === run.jobId)?.id === run.id) {
    return [{ label: t("operations.retry"), onSelect: () => operate(run, "retry") }];
  }
  return [];
}
</script>

<template>
  <section class="min-w-0 space-y-3" aria-labelledby="sync-records-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SectionTitle icon="lucide:list" title-id="sync-records-heading" :title="t('operations.recordSection')" />
      <UButton icon="lucide:rotate-cw" color="neutral" variant="ghost" :aria-label="t('operations.refresh')" :loading="refreshing" :disabled="!!busy" @click="refresh" />
    </div>
    <UTabs v-model="tab" :items="tabs" :content="false" class="w-full max-w-md" />

    <div v-if="tab === 'transfers'" class="min-w-0">
      <p v-if="runError" role="alert" class="text-sm text-error">{{ actionErrorMessage(runError, t("errors.generic"), t("errors.serverBusy")) }}</p>
      <EmptyState v-else-if="!runs?.length" icon="lucide:arrow-left-right" :text="t('operations.noTransfers')" />
      <ul v-else class="divide-y divide-default rounded-md border border-default">
        <li v-for="run in runs" :key="run.id" class="min-w-0 px-3 py-2">
          <div class="flex h-10 min-w-0 items-center gap-2">
            <StatusDot :label="recordLabel(run)" :tone="recordTone(run.status)" />
            <span
              class="min-w-0 flex-1 truncate text-sm font-medium"
              :title="run.currentPath || (run.trigger === 'immediate' ? t(run.mode === 'move' ? 'operations.moveAcross' : 'operations.copyAcross') : run.name)"
            >{{ run.trigger === "immediate" ? t(run.mode === "move" ? "operations.moveAcross" : "operations.copyAcross") : run.name }}</span>
            <span class="shrink-0 text-xs text-muted tabular-nums">{{ formatWhen(run.startedAt) }}</span>
            <UBadge
              size="sm"
              color="neutral"
              variant="subtle"
              :title="run.trigger === 'immediate' ? t('operations.immediateFiles', { copied: run.stats.copied, total: run.stats.scanned }) : t('operations.files', { count: run.stats.copied })"
            >{{ run.stats.copied }}</UBadge>
            <UBadge size="sm" color="neutral" variant="subtle">{{ formatBytes(run.stats.bytes) }}</UBadge>
            <UBadge v-if="active(run.status) && run.stopRequested" size="sm" color="warning" variant="subtle">{{ t("operations.stopPending") }}</UBadge>
            <AppDropdownMenu
              v-if="busy === run.id || actions(run).length"
              :items="actions(run)"
            >
              <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :loading="busy === run.id" :disabled="!!busy" :aria-label="t('operations.actions')" />
            </AppDropdownMenu>
          </div>
          <div v-if="active(run.status)" class="mt-1 flex items-center gap-2 pl-4">
            <UProgress :model-value="progressValue(run)" size="xs" class="min-w-0 flex-1" :aria-label="t('operations.status.running')" />
            <span v-if="progressValue(run) != null" class="w-10 shrink-0 text-right text-xs text-muted tabular-nums">{{ progressValue(run) }}%</span>
          </div>
          <details v-if="run.errors.length" class="mt-1 pl-4">
            <summary class="cursor-pointer text-xs text-error">{{ t("operations.errorCount", { count: run.errors.length }) }}</summary>
            <p v-for="(problem, index) in run.errors" :key="index" class="break-words text-xs text-error">
              {{ [problem.path, problem.message].filter(Boolean).join(" · ") }}
            </p>
          </details>
        </li>
      </ul>
    </div>

    <div v-else class="min-w-0">
      <p v-if="activityError" role="alert" class="text-sm text-error">{{ actionErrorMessage(activityError, t("errors.generic"), t("errors.serverBusy")) }}</p>
      <EmptyState v-else-if="!activity?.length" icon="lucide:activity" :text="t('operations.noActivity')" />
      <ul v-else class="divide-y divide-default rounded-md border border-default">
        <li v-for="item in activity" :key="item.id" class="flex h-12 min-w-0 items-center gap-2 px-3">
          <Icon :name="eventIcons[item.operation] || 'lucide:file'" class="size-4 shrink-0 text-muted" />
          <span class="min-w-0 flex-1 truncate text-sm" :title="item.path">{{ item.storageName ? `${item.storageName} · /` : "" }}{{ item.previousPath ? `${item.previousPath} → ` : "" }}{{ item.path }}</span>
          <UBadge v-if="item.source.startsWith('dav:')" size="sm" color="neutral" variant="subtle">WebDAV</UBadge>
          <time class="shrink-0 text-xs text-muted tabular-nums" :datetime="new Date(item.createdAt).toISOString()">{{ formatWhen(item.createdAt) }}</time>
        </li>
      </ul>
    </div>
  </section>
</template>
