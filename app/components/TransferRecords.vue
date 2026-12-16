<script setup lang="ts">
const { t } = useI18n();
const toast = useToast();
const { data: runs, refresh: refreshRuns, error: runError } = await useFetch("/api/transfers");
const { data: activity, refresh: refreshActivity, error: activityError } = await useFetch("/api/transfers/activity");
const tab = ref("transfers");
const tabs = computed(() => [
  { label: t("operations.transferTab"), value: "transfers" },
  { label: t("operations.activity"), value: "activity" },
]);
const busy = ref("");
const formatWhen = (value: number) => new Date(value).toLocaleString();
const active = (status: string) => status === "running" || status === "queued";
const progressValue = (run: NonNullable<typeof runs.value>[number]) => {
  if (run.trigger !== "immediate") return undefined;
  const total = Number(run.stats?.scanned || 0);
  if (!total) return undefined;
  return Math.min(100, Math.round((Number(run.stats.copied || 0) / total) * 100));
};
const retryable = (status: string) => ["failed", "partial", "paused", "cancelled"].includes(status);
const refresh = () => Promise.all([refreshRuns(), refreshActivity()]);
let timer: ReturnType<typeof setInterval>;
onMounted(() => { timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000); });
onBeforeUnmount(() => clearInterval(timer));

async function operate(run: NonNullable<typeof runs.value>[number], operation: "pause" | "cancel" | "retry") {
  if (busy.value) return;
  busy.value = run.id;
  try {
    if (operation === "retry") {
      const result = await $fetch(`/api/sync/jobs/${run.jobId}/run`, { method: "POST", body: { retry: true } });
      if (result.skipped) toast.add({ title: t("operations.runSkipped") });
    } else {
      await $fetch(`/api/transfers/${run.id}`, { method: "POST", body: { operation } });
    }
    await refreshRuns();
  } catch (error: any) {
    toast.add({ title: error?.data?.message || t("errors.generic"), color: "error" });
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
      <h2 id="sync-records-heading" class="min-w-0 text-base font-medium text-highlighted">{{ t("operations.recordSection") }}</h2>
      <UButton icon="lucide:rotate-cw" color="neutral" variant="ghost" :aria-label="t('operations.refresh')" @click="refresh" />
    </div>
    <UTabs v-model="tab" :items="tabs" :content="false" class="w-full max-w-md" />

    <div v-if="tab === 'transfers'" class="min-w-0">
      <p v-if="runError" role="alert" class="text-sm text-error">{{ t("errors.generic") }}</p>
      <p v-else-if="!runs?.length" class="text-sm text-muted">{{ t("operations.noTransfers") }}</p>
      <ul v-else class="divide-y divide-default rounded-md border border-default">
        <li v-for="run in runs" :key="run.id" class="min-w-0 space-y-2 px-3 py-3 sm:px-4">
          <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <UTooltip :text="t(`operations.status.${run.status}`)">
                  <span tabindex="0" role="img" :aria-label="t(`operations.status.${run.status}`)"
                    class="size-2 shrink-0 rounded-full"
                    :class="active(run.status) ? 'bg-primary' : run.status === 'success' ? 'bg-success' : run.status === 'cancelled' ? 'bg-neutral-400' : 'bg-error'" />
                </UTooltip>
                <span class="truncate text-sm font-medium">{{ run.trigger === "immediate" ? t(run.mode === "move" ? "operations.moveAcross" : "operations.copyAcross") : run.name }}</span>
              </div>
              <p class="truncate text-xs text-muted max-sm:whitespace-normal max-sm:break-words">{{ run.trigger === "immediate" ? t("operations.immediateFiles", { copied: run.stats.copied, total: run.stats.scanned }) : t("operations.files", { count: run.stats.copied }) }} · {{ formatBytes(run.stats.bytes) }} · {{ formatWhen(run.startedAt) }}</p>
            </div>
            <UDropdownMenu v-if="actions(run).length" :items="actions(run)">
              <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :loading="busy === run.id" :aria-label="t('operations.actions')" />
            </UDropdownMenu>
          </div>
          <div v-if="active(run.status)" class="flex items-center gap-2">
            <UProgress :model-value="progressValue(run)" size="xs" class="min-w-0 flex-1" :aria-label="t('operations.status.running')" />
            <span v-if="progressValue(run) != null" class="w-10 shrink-0 text-right text-xs text-muted tabular-nums">{{ progressValue(run) }}%</span>
          </div>
          <p v-if="active(run.status) && run.stopRequested" class="text-xs text-muted">{{ t("operations.stopPending") }}</p>
          <p v-if="active(run.status) && !run.canStop" class="text-xs text-muted">{{ t("operations.controlUnavailable") }}</p>
          <p v-if="run.currentPath" class="truncate text-xs text-muted" :title="run.currentPath">{{ run.currentPath }}</p>
          <p v-for="(problem, index) in run.errors.slice(0, 3)" :key="index" class="break-words text-xs text-error">
            {{ [problem.path, problem.message].filter(Boolean).join(" · ") }}
          </p>
        </li>
      </ul>
    </div>

    <div v-else class="min-w-0">
      <p v-if="activityError" role="alert" class="text-sm text-error">{{ t("errors.generic") }}</p>
      <p v-else-if="!activity?.length" class="text-sm text-muted">{{ t("operations.noActivity") }}</p>
      <ul v-else class="divide-y divide-default rounded-md border border-default">
        <li v-for="item in activity" :key="item.id" class="min-w-0 space-y-1 px-3 py-2 sm:px-4">
          <div class="flex flex-wrap justify-between gap-x-3 text-xs text-muted">
            <span>{{ t(`operations.event.${item.operation}`) }}<template v-if="item.source.startsWith('dav:')"> · WebDAV</template></span>
            <time :datetime="new Date(item.createdAt).toISOString()">{{ formatWhen(item.createdAt) }}</time>
          </div>
          <p class="truncate text-sm" :title="item.path">{{ item.storageName ? `${item.storageName} · /` : "" }}{{ item.previousPath ? `${item.previousPath} → ` : "" }}{{ item.path }}</p>
        </li>
      </ul>
    </div>
  </section>
</template>
