<script setup lang="ts">
const { t, locale } = useI18n();
const toast = useAppToast();
const { ask } = useConfirm();
type ActivityRow = {
  id: string;
  operation: string;
  source: string;
  storageName?: string | null;
  path: string;
  previousPath?: string | null;
  createdAt: number;
  status: string;
};
const { data: runs, refresh: refreshRuns, error: runError } = await useFetch("/api/transfers");
type RunRow = NonNullable<typeof runs.value>[number];
const { data: activity, refresh: refreshActivity, error: activityError } = await useFetch<ActivityRow[]>("/api/transfers/activity");
const tab = ref("transfers");
const tabs = computed(() => [
  { label: t("operations.transferTab"), value: "transfers" },
  { label: t("operations.activity"), value: "activity" },
]);
const busy = ref("");
const formatWhen = (value: number) => formatRelative(value, t, locale.value) || "—";
const active = (status: string) => status === "running" || status === "queued";
const shortText = (value: string, max = 72) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
const runName = (run: RunRow) => run.trigger === "immediate"
  ? t(run.mode === "move" ? "operations.moveAcross" : "operations.copyAcross")
  : run.name;
const activityPath = (item: ActivityRow) => item.previousPath ? `${item.previousPath} → ${item.path}` : item.path;
const deletableRuns = computed(() => (runs.value || []).filter(run => !active(run.status)));
const deletableActivity = computed(() => (activity.value || []).filter(item => item.status !== "pending"));
const clearTab = computed(() => tab.value === "transfers" ? "clear-runs" : "clear-activity");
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
    await (tab.value === "transfers" ? refreshRuns() : refreshActivity());
  } finally {
    refreshing.value = false;
  }
}
watch(tab, value => {
  if (value === "transfers") void refreshRuns();
  else void refreshActivity();
});
let idleTicks = 0;
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  timer = setInterval(() => {
    if (document.hidden) return;
    idleTicks++;
    if (tab.value === "activity" || runs.value?.some(run => active(run.status)) || idleTicks >= 3) {
      idleTicks = 0;
      void refresh();
    }
  }, 5000);
});
onBeforeUnmount(() => clearInterval(timer));

async function operate(run: RunRow, operation: "pause" | "cancel" | "retry") {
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

async function removeRun(run: RunRow) {
  if (busy.value) return;
  const ok = await ask({
    title: t("operations.deleteRecord"),
    description: t("operations.deleteRecordConfirm", { name: shortText(runName(run), 60) }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!ok || busy.value) return;
  busy.value = run.id;
  try {
    await $fetch(`/api/transfers/${encodeURIComponent(run.id)}`, { method: "DELETE" });
    toast.add({ title: t("operations.recordDeleted"), color: "success" });
    await refreshRuns();
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic")), color: "error" });
  } finally {
    busy.value = "";
  }
}

async function clearRuns() {
  if (busy.value) return;
  const ok = await ask({
    title: t("operations.clearRecords"),
    description: t("operations.clearRecordsConfirm"),
    confirmLabel: t("operations.clearRecords"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!ok || busy.value) return;
  busy.value = "clear-runs";
  try {
    const result = await $fetch<{ deleted: number; kept: number }>("/api/transfers", { method: "DELETE" });
    toast.add({
      title: t("operations.recordsCleared"),
      description: t("operations.recordsClearedCount", { count: result.deleted }),
      color: "success",
    });
    await refreshRuns();
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic")), color: "error" });
  } finally {
    busy.value = "";
  }
}

async function removeActivity(item: ActivityRow) {
  if (busy.value) return;
  const ok = await ask({
    title: t("operations.deleteActivity"),
    description: t("operations.deleteActivityConfirm", { path: shortText(activityPath(item), 80) }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!ok || busy.value) return;
  busy.value = `activity:${item.id}`;
  try {
    await $fetch(`/api/transfers/activity/${encodeURIComponent(item.id)}`, { method: "DELETE" });
    toast.add({ title: t("operations.activityDeleted"), color: "success" });
    await refreshActivity();
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic")), color: "error" });
  } finally {
    busy.value = "";
  }
}

async function clearActivity() {
  if (busy.value) return;
  const ok = await ask({
    title: t("operations.clearActivity"),
    description: t("operations.clearActivityConfirm"),
    confirmLabel: t("operations.clearActivity"),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  if (!ok || busy.value) return;
  busy.value = "clear-activity";
  try {
    const result = await $fetch<{ deleted: number; kept: number }>("/api/transfers/activity", { method: "DELETE" });
    toast.add({
      title: t("operations.activityCleared"),
      description: t("operations.activityClearedCount", { count: result.deleted }),
      color: "success",
    });
    await refreshActivity();
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic")), color: "error" });
  } finally {
    busy.value = "";
  }
}

function clearCurrent() {
  if (tab.value === "transfers") void clearRuns();
  else void clearActivity();
}

function actions(run: RunRow) {
  if (run.canStop && !run.stopRequested) return [
    ...(run.trigger !== "immediate" ? [{ label: t("operations.pause"), onSelect: () => operate(run, "pause") }] : []),
    { label: t("operations.cancel"), onSelect: () => operate(run, "cancel") },
  ];
  const items = [];
  if (run.trigger !== "immediate" && retryable(run.status) && runs.value?.find(entry => entry.jobId === run.jobId)?.id === run.id) {
    items.push({ label: t("operations.retry"), onSelect: () => operate(run, "retry") });
  }
  if (!active(run.status)) {
    items.push({
      label: t("common.delete"),
      icon: "lucide:trash",
      color: "error",
      onSelect: () => { void removeRun(run); },
    });
  }
  return items;
}

function activityActions(item: ActivityRow) {
  return [{
    label: t("common.delete"),
    icon: "lucide:trash",
    color: "error",
    onSelect: () => { void removeActivity(item); },
  }];
}
</script>

<template>
  <section class="min-w-0 space-y-3" aria-labelledby="sync-records-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SectionTitle icon="lucide:list" title-id="sync-records-heading" :title="t('operations.recordSection')" />
      <UButton icon="lucide:rotate-cw" color="neutral" variant="ghost" :aria-label="t('operations.refresh')" :loading="refreshing" :disabled="!!busy" @click="refresh" />
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <UTabs v-model="tab" :items="tabs" :content="false" class="min-w-0 max-w-md flex-1" />
      <UButton
        icon="lucide:trash"
        color="error"
        variant="ghost"
        :loading="busy === clearTab"
        :disabled="!!busy || (tab === 'transfers' ? !deletableRuns.length : !deletableActivity.length)"
        @click="clearCurrent"
      >
        {{ t(tab === "transfers" ? "operations.clearRecords" : "operations.clearActivity") }}
      </UButton>
    </div>

    <div v-if="tab === 'transfers'" class="min-w-0">
      <p v-if="runError" role="alert" class="text-sm text-error">{{ actionErrorMessage(runError, t("errors.generic"), t("errors.serverBusy")) }}</p>
      <EmptyState v-else-if="!runs?.length" icon="lucide:arrow-left-right" :text="t('operations.noTransfers')" />
      <ul v-else class="divide-y divide-default rounded-md border border-default">
        <li v-for="run in runs" :key="run.id" class="min-w-0 px-3 py-2">
          <div class="flex h-10 min-w-0 items-center gap-2">
            <StatusDot :label="recordLabel(run)" :tone="recordTone(run.status)" />
            <span
              class="min-w-0 flex-1 truncate text-sm font-medium"
              :title="run.currentPath || runName(run)"
            >{{ runName(run) }}</span>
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
          <AppDropdownMenu v-if="item.status !== 'pending'" :items="activityActions(item)">
            <UButton
              icon="lucide:ellipsis"
              color="neutral"
              variant="ghost"
              :loading="busy === `activity:${item.id}`"
              :disabled="!!busy"
              :aria-label="t('operations.actions')"
            />
          </AppDropdownMenu>
        </li>
      </ul>
    </div>
  </section>
</template>
