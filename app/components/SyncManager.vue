<script setup lang="ts">
import type { SyncJob, SyncRun } from "~~/server/storage/types";
import { foldersWithinSource, nextSyncName, syncFolderLabel } from "~/utils/sync-form";

const { t, locale } = useI18n();
const route = useRoute();
const toast = useAppToast();
const { data: jobs, error: jobsError, refresh } = useFetch("/api/sync/jobs", { lazy: true });
type JobRow = NonNullable<typeof jobs.value>[number];
const { data: storages, error: storagesError } = useStorages();
const formOpen = ref(false);
const folderScope = ref(false);
const folderDialogOpen = ref(false);
const folderKind = ref<"source" | "target">("source");
const historyOpen = ref(false);
const deleteOpen = ref(false);
const editingJob = shallowRef<SyncJob>();
const editingId = computed(() => editingJob.value?.id ?? "");
const historyJob = ref<SyncJob>();
const deleting = ref<SyncJob>();
const runs = ref<SyncRun[]>([]);
const busy = ref(false);
const busyJob = ref("");
const openingForm = ref(false);
const defaults = () => ({
  name: "",
  sourceStorageId: "primary",
  sourcePrefix: "",
  sourceFolders: [] as string[],
  targetStorageId: "",
  targetPrefix: "",
  mode: "incremental",
  deletePolicy: "keep",
  conflict: "newer",
  includes: "*",
  excludes: ".DS_Store, *.tmp",
  retries: 3,
  deleteThreshold: 100,
  eventTrigger: undefined as boolean | undefined,
  weeklyFullVerify: false,
  scheduleKind: "manual",
  everyMinutes: 60,
  cronExpr: "0 3 * * *",
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
});
const editing = ref(defaults());
const advancedChanged = computed(() => {
  const form = editing.value;
  const baseline = defaults();
  return !!editingId.value && (
    form.deletePolicy !== baseline.deletePolicy || form.conflict !== baseline.conflict ||
    form.includes !== baseline.includes || form.excludes !== baseline.excludes ||
    form.retries !== baseline.retries || form.deleteThreshold !== baseline.deleteThreshold ||
    form.weeklyFullVerify || (form.eventTrigger !== undefined && form.eventTrigger !== (form.scheduleKind !== "manual"))
  );
});
const folderStorage = computed(() => folderKind.value === "source" ? editing.value.sourceStorageId : editing.value.targetStorageId);
const folderPrefix = computed(() => folderKind.value === "source" ? editing.value.sourcePrefix : editing.value.targetPrefix);

function openFolderDialog(kind: "source" | "target") {
  folderKind.value = kind;
  folderDialogOpen.value = true;
}

function chooseFolder(path: string) {
  if (folderKind.value === "source") {
    editing.value.sourcePrefix = path;
    editing.value.sourceFolders = foldersWithinSource(editing.value.sourceFolders, path);
    if (!editing.value.sourceFolders.length) changeScope(false);
  } else {
    editing.value.targetPrefix = path;
  }
  folderDialogOpen.value = false;
}
const modes: Record<string, string> = {
  incremental: "settings.syncIncremental", full: "settings.syncFull", transfer: "operations.transferMode",
};
let idleTicks = 0;
let poll: ReturnType<typeof setInterval>;
onMounted(() => {
  poll = setInterval(() => {
    if (document.hidden || busy.value) return;
    idleTicks++;
    if (jobs.value?.some(job => job.runStatus === "running" || job.runStatus === "queued") || idleTicks >= 3) {
      idleTicks = 0;
      void refresh();
    }
  }, 5000);
});
onBeforeUnmount(() => clearInterval(poll));
const choices = computed(() => (storages.value || []).map(item => ({ label: displayName(item.name), value: item.id })));
const targets = computed(() => choices.value.filter(item =>
  item.value !== editing.value.sourceStorageId &&
  storages.value?.some(storage => storage.id === item.value && !storage.readOnly && storage.enabled)
));
const storageName = (id: string) =>
  choices.value.find(item => item.value === id)?.label || t("operations.missingStorage");
const storagePath = (id: string, path: string) => `${storageName(id)} · /${path}`;
const formatWhen = (value?: number) => value ? formatRelative(value, t, locale.value) : "—";
const historyDateFormat = computed(() => new Intl.DateTimeFormat(locale.value, {
  dateStyle: "medium",
  timeStyle: "medium",
}));
const scheduleLabel = (job: JobRow) => {
  if (job.schedule.kind === "interval") return t("settings.everyMinutesValue", { n: job.schedule.everyMinutes });
  if (job.schedule.kind === "cron") return t("settings.syncCron");
  return t("settings.syncManual");
};
const scheduleDetail = (job: JobRow) => job.schedule.kind === "cron" ? job.schedule.expr : scheduleLabel(job);

async function openForm(job?: SyncJob) {
  if (openingForm.value || busy.value) return;
  editingJob.value = job;
  const form = defaults();
  if (job) {
    Object.assign(form, {
      name: job.name, sourceStorageId: job.sourceStorageId || "primary",
      sourcePrefix: job.sourcePrefix, sourceFolders: [...(job.sourceFolders ?? [])], targetStorageId: job.targetStorageId, targetPrefix: job.targetPrefix,
      mode: job.mode, deletePolicy: job.deletePolicy, conflict: job.conflict,
      includes: (job.includes ?? ["*"]).join(", "),
      excludes: job.excludes.join(", "), scheduleKind: job.schedule.kind,
      retries: job.retries ?? form.retries, deleteThreshold: job.deleteThreshold ?? form.deleteThreshold,
      eventTrigger: job.eventTrigger, weeklyFullVerify: job.weeklyFullVerify ?? form.weeklyFullVerify,
    });
    if (job.schedule.kind === "interval") form.everyMinutes = job.schedule.everyMinutes;
    if (job.schedule.kind === "cron") {
      form.cronExpr = job.schedule.expr;
      form.tz = job.schedule.tz || "UTC";
    }
  } else {
    openingForm.value = true;
    try {
      const policy = await $fetch<{
        mode: string;
        deletePolicy: string;
        conflict: string;
        excludes: string;
        scheduleKind: string;
        everyMinutes: number;
        cronExpr: string;
        tz: string;
      }>("/api/user/sync-defaults");
      Object.assign(form, {
        mode: policy.mode,
        deletePolicy: policy.deletePolicy,
        conflict: policy.conflict,
        excludes: policy.excludes,
        scheduleKind: policy.scheduleKind,
        everyMinutes: policy.everyMinutes,
        cronExpr: policy.cronExpr,
        tz: policy.tz || form.tz,
      });
    } catch (error) {
      toast.add({ title: t("feedback.syncDefaultsFailed"), description: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error" });
    } finally {
      openingForm.value = false;
    }
    if (typeof route.query.source === "string" && choices.value.some(item => item.value === route.query.source)) {
      form.sourceStorageId = route.query.source;
    }
    if (typeof route.query.path === "string") form.sourcePrefix = route.query.path;
    form.name = nextSyncName((jobs.value ?? []).map(job => job.name), number => t("operations.generatedName", { number }));
  }
  editing.value = form;
  folderScope.value = form.sourceFolders.length > 0;
  formTouched.value = false;
  cronValid.value = true;
  formOpen.value = true;
}

watch(() => [route.query.create, route.query.source, route.query.path], () => {
  if (route.query.create === "1") openForm();
});
onMounted(() => {
  if (route.query.create === "1") openForm();
});

async function action(work: () => Promise<void>, jobId = "", reload = true) {
  if (busy.value) return;
  busy.value = true;
  busyJob.value = jobId;
  try {
    await work();
    if (reload) await refresh();
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = false;
    busyJob.value = "";
  }
}

const formTouched = ref(false);
const cronValid = ref(true);
const cronError = computed(() => editing.value.scheduleKind === "cron" && !cronValid.value
  ? t("settings.syncCronInvalid") : "");
const formError = computed(() => {
  if (!formTouched.value) return "";
  if (!String(editing.value.name || "").trim()) return t("create.nameRequired");
  return "";
});
const selectBelow = { side: "bottom", avoidCollisions: false } as const;
const scopeOptions = computed(() => [
  { label: t("operations.allFiles"), value: "all" },
  { label: t("operations.selectedFolders"), value: "folders" },
]);
const scopeError = computed(() => {
  const base = editing.value.sourcePrefix.replace(/^\/+|\/+$/g, "");
  const folders = editing.value.sourceFolders;
  return foldersWithinSource(folders, base).length !== folders.length
    ? t("operations.folderOutsideSource") : "";
});
function changeScope(scoped: boolean) {
  folderScope.value = scoped;
  if (!scoped) editing.value.sourceFolders = [];
}
function updateFolders(folders: string[]) {
  editing.value.sourceFolders = folders;
  if (!folders.length) changeScope(false);
}
function changeSource() {
  editing.value.sourcePrefix = "";
  if (editing.value.sourceStorageId === editing.value.targetStorageId) {
    editing.value.targetStorageId = "";
    editing.value.targetPrefix = "";
  }
  changeScope(false);
}
function save() {
  formTouched.value = true;
  if (formError.value || cronError.value || scopeError.value || (folderScope.value && !editing.value.sourceFolders.length)) return;
  const form = editing.value;
  const previous = editingJob.value;
  const schedule = form.scheduleKind === "interval"
    ? { kind: "interval", everyMinutes: Number(form.everyMinutes) }
    : form.scheduleKind === "cron" ? { kind: "cron", expr: form.cronExpr, tz: form.tz } : { kind: "manual" };
  return action(async () => {
    await $fetch(editingId.value ? `/api/sync/jobs/${editingId.value}` : "/api/sync/jobs", {
      method: editingId.value ? "PUT" : "POST",
      body: {
        ...form, schedule,
        mirrorDeletes: form.deletePolicy !== "keep",
        includes: previous && form.includes === (previous.includes ?? ["*"]).join(", ")
          ? previous.includes : form.includes.split(",").map(item => item.trim()).filter(Boolean),
        excludes: previous && form.excludes === previous.excludes.join(", ")
          ? previous.excludes : form.excludes.split(",").map(item => item.trim()).filter(Boolean),
      },
    });
    formOpen.value = false;
    toast.add({ title: t("feedback.syncSaved"), color: "success" });
  });
}

async function loadHistory(job: SyncJob) {
  runs.value = await $fetch(`/api/sync/jobs/${job.id}/runs`);
}

function run(job: SyncJob, retry = false) {
  if (isRunning(job)) {
    toast.add({ title: t("operations.runAlreadyRunning") });
    return;
  }
  return action(async () => {
    const result = await $fetch<{ skipped?: boolean; reason?: string }>(`/api/sync/jobs/${job.id}/run`, {
      method: "POST",
      body: { retry },
    });
    const skipped = result.skipped
      ? result.reason === "running" ? "operations.runAlreadyRunning" : "operations.runSkipped"
      : "settings.syncRan";
    toast.add({ title: t(skipped), color: result.skipped ? "neutral" : "success" });
    if (historyOpen.value) await loadHistory(job);
  }, job.id);
}

function actions(job: JobRow) {
  return [
    { label: t("settings.syncRun"), disabled: busy.value || !job.enabled || !!job.pausedReason || isRunning(job), onSelect: () => run(job) },
    { label: t("operations.edit"), onSelect: () => openForm(job) },
    {
      label: t(job.enabled ? "operations.disable" : "operations.enable"),
      onSelect: () => action(async () => {
        await $fetch(`/api/sync/jobs/${job.id}`, { method: "PUT", body: { enabled: !job.enabled } });
        toast.add({ title: t(job.enabled ? "feedback.syncDisabled" : "feedback.syncEnabled"), color: "success" });
      }, job.id),
    },
    { label: t("settings.syncHistory"), onSelect: () => action(async () => {
      await loadHistory(job);
      historyJob.value = job;
      historyOpen.value = true;
    }, job.id, false) },
    { label: t("common.delete"), onSelect: () => { deleting.value = job; deleteOpen.value = true; } },
  ];
}

function remove() {
  return action(async () => {
    await $fetch(`/api/sync/jobs/${deleting.value?.id}`, { method: "DELETE" });
    deleteOpen.value = false;
    toast.add({ title: t("feedback.syncRemoved"), color: "success" });
  });
}

const isRunning = (job: { runStatus?: string }) => job.runStatus === "running" || job.runStatus === "queued";

function status(job: JobRow) {
  if (job.pausedReason) return t("operations.status.paused");
  if (!job.enabled) return t("operations.disabled");
  return t(job.runStatus ? `operations.status.${job.runStatus}` : job.failedPaths?.length ? "operations.status.failed" : "operations.enabled");
}
function tone(job: JobRow): "ok" | "run" | "error" | "off" {
  if (isRunning(job)) return "run";
  if (job.pausedReason || job.failedPaths?.length || job.runStatus === "failed" || job.runStatus === "partial" || job.runStatus === "blocked") return "error";
  return job.enabled ? "ok" : "off";
}
function runTone(status: string): "ok" | "run" | "error" | "off" {
  if (status === "running" || status === "queued") return "run";
  if (status === "success") return "ok";
  if (status === "cancelled" || status === "paused") return "off";
  return "error";
}
</script>

<template>
  <section class="folder-panel min-w-0 space-y-4" aria-labelledby="sync-tasks-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SectionTitle icon="lucide:refresh-cw" title-id="sync-tasks-heading" :title="t('operations.taskSection')" :count="jobs?.length" />
      <UButton icon="lucide:plus" color="primary" variant="solid" :loading="openingForm" :disabled="busy || !!storagesError" @click="openForm()">{{ t("common.new") }}</UButton>
    </div>

    <p v-if="jobsError || storagesError" role="alert" class="text-sm text-error">{{ actionErrorMessage(jobsError || storagesError, t("errors.generic"), t("errors.serverBusy")) }}</p>
    <EmptyState v-if="!jobsError && !(jobs || []).length" icon="lucide:refresh-cw" :text="t('operations.noJobs')" />
    <ul v-else class="folder-item-grid">
      <li v-for="job in jobs || []" :key="job.id" class="min-w-0 rounded-2xl border border-default p-4 sm:p-6">
        <div class="flex min-w-0 items-center gap-2">
          <StatusDot :label="status(job)" :tone="tone(job)" />
          <span class="min-w-0 flex-1 truncate text-sm font-medium" :title="job.name">{{ job.name }}</span>
          <span class="shrink-0 text-xs text-muted tabular-nums">{{ formatWhen(job.lastRunAt) }}</span>
          <AppDropdownMenu
            :items="actions(job)"
          >
            <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" :loading="busyJob === job.id" :disabled="busy || openingForm" />
          </AppDropdownMenu>
        </div>
        <div class="mt-2 flex min-w-0 items-center gap-1.5 text-sm">
          <Icon name="lucide:hard-drive" class="size-3.5 shrink-0 text-muted" />
          <span class="min-w-0 truncate" :title="storagePath(job.sourceStorageId || 'primary', job.sourcePrefix)">{{ storageName(job.sourceStorageId || "primary") }}</span>
          <Icon name="lucide:arrow-right" class="size-3.5 shrink-0 text-muted" />
          <Icon name="lucide:hard-drive" class="size-3.5 shrink-0 text-muted" />
          <span class="min-w-0 truncate" :title="storagePath(job.targetStorageId, job.targetPrefix)">{{ storageName(job.targetStorageId) }}</span>
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-1.5">
          <UBadge size="sm" color="neutral" variant="subtle">{{ t(modes[job.mode] || "operations.mode") }}</UBadge>
          <UBadge size="sm" color="neutral" variant="subtle" :title="scheduleDetail(job)">{{ scheduleLabel(job) }}</UBadge>
          <UBadge
            v-if="job.sourceFolders?.length"
            size="sm"
            color="neutral"
            variant="subtle"
            :title="job.sourceFolders.map((folder) => `/${folder}`).join(', ')"
          >{{ t("operations.folderCount", job.sourceFolders.length) }}</UBadge>
        </div>
        <SyncProgress
          v-if="isRunning(job)"
          class="mt-2"
          :run="{ status: job.runStatus, phase: job.runPhase, stats: job.runStats }"
        />
      </li>
    </ul>

    <UModal v-model:open="deleteOpen" :title="t('operations.deleteSyncTask')" :description="t('operations.deleteSyncConfirm', { name: deleting?.name ?? '' })">
      <template #footer>
        <UButton color="neutral" variant="outline" @click="deleteOpen = false">{{ t("common.cancel") }}</UButton>
        <UButton color="error" variant="solid" :loading="busy" @click="remove">{{ t("common.delete") }}</UButton>
      </template>
    </UModal>
    <UModal v-model:open="historyOpen" :title="t('settings.syncHistory')" :description="historyJob?.name">
      <template #body>
        <EmptyState v-if="!runs.length" icon="lucide:history" :text="t('settings.syncNoRuns')" />
        <ul v-else class="divide-y divide-default">
          <li v-for="entry in runs" :key="entry.id" class="py-2 text-sm">
            <div class="flex min-h-10 min-w-0 items-center gap-2">
              <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <StatusDot :label="t(`operations.status.${entry.status}`)" :tone="runTone(entry.status)" />
                <span>{{ t(`operations.status.${entry.status}`) }}</span>
                <time :datetime="new Date(entry.startedAt).toISOString()" class="text-muted tabular-nums">
                  {{ historyDateFormat.format(entry.startedAt) }}
                </time>
              </div>
              <UBadge size="sm" color="neutral" variant="subtle" :title="t('settings.syncStats', entry.stats)">{{ entry.stats.copied }}</UBadge>
              <UBadge v-if="entry.stats.failed" size="sm" color="error" variant="subtle">{{ entry.stats.failed }}</UBadge>
              <UButton v-if="historyJob && historyJob.enabled && ['failed', 'partial', 'paused', 'cancelled'].includes(entry.status) && entry.id === runs[0]?.id"
                size="xs" color="neutral" variant="outline" :loading="busy" :disabled="busy || isRunning(historyJob)" @click="run(historyJob, true)">{{ t("operations.retry") }}</UButton>
            </div>
            <details v-if="entry.errors.length" class="mt-1 pl-4">
              <summary class="cursor-pointer text-xs text-error">{{ t("operations.errorCount", { count: entry.errors.length }) }}</summary>
              <p v-for="(problem, index) in entry.errors" :key="index" class="break-words text-xs text-error">
                {{ [problem.path, problem.message].filter(Boolean).join(" · ") }}
              </p>
            </details>
          </li>
        </ul>
      </template>
    </UModal>
    <UModal v-model:open="formOpen" :title="t(editingId ? 'operations.edit' : 'operations.addSync')"
      :description="t('operations.syncDirection')"
      :ui="{ content: 'bg-(--ui-bg)! sm:max-w-2xl', description: 'sr-only', header: 'px-4 py-3 sm:px-5 sm:py-3', body: 'p-4 sm:p-5', footer: 'justify-end px-4 py-3 sm:px-5 sm:py-3' }">
      <template #body>
        <form id="sync-job-form" class="folder-form grid gap-3" @submit.prevent="save">
          <UFormField :label="t('operations.name')" :error="formError || undefined">
            <UInput v-model="editing.name" class="w-full" required @input="formTouched = true" />
          </UFormField>
          <div class="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <fieldset class="min-w-0 rounded-lg border border-default bg-muted/40 px-3 pb-3">
              <legend class="px-1 text-sm font-medium text-highlighted">
                <span class="flex items-center gap-1.5">
                  <Icon name="lucide:folder-up" class="size-4 text-primary" aria-hidden="true" />
                  {{ t("operations.source") }}
                </span>
              </legend>
              <div class="mt-1 grid min-w-0 gap-2">
                <USelect v-model="editing.sourceStorageId" :items="choices" class="min-w-0 w-full" :content="selectBelow"
                  :aria-label="t('operations.sourceStorage')" @update:model-value="changeSource" />
                <UButton type="button" icon="lucide:folder" color="neutral" variant="outline"
                  class="min-w-0 justify-start bg-default" :title="syncFolderLabel(editing.sourcePrefix, t('operations.folderRoot'))"
                  :aria-label="t('operations.chooseSourceFolder', { path: syncFolderLabel(editing.sourcePrefix, t('operations.folderRoot')) })"
                  @click="openFolderDialog('source')">
                  <span class="truncate">{{ syncFolderLabel(editing.sourcePrefix, t('operations.folderRoot')) }}</span>
                </UButton>
              </div>
            </fieldset>
            <span class="grid size-8 place-items-center justify-self-center rounded-full bg-primary/10 text-primary" aria-hidden="true">
              <Icon name="lucide:arrow-right" class="size-4 rotate-90 sm:rotate-0" />
            </span>
            <fieldset class="min-w-0 rounded-lg border border-default bg-muted/40 px-3 pb-3">
              <legend class="px-1 text-sm font-medium text-highlighted">
                <span class="flex items-center gap-1.5">
                  <Icon name="lucide:folder-down" class="size-4 text-primary" aria-hidden="true" />
                  {{ t("operations.destination") }}
                </span>
              </legend>
              <div class="mt-1 grid min-w-0 gap-2">
                <USelect v-model="editing.targetStorageId" :items="targets" class="min-w-0 w-full" :content="selectBelow"
                  :placeholder="t('operations.selectStorage')" :aria-label="t('operations.targetStorage')"
                  @update:model-value="editing.targetPrefix = ''" />
                <UButton type="button" icon="lucide:folder" color="neutral" variant="outline"
                  class="min-w-0 justify-start bg-default" :disabled="!editing.targetStorageId"
                  :title="syncFolderLabel(editing.targetPrefix, t('operations.folderRoot'))"
                  :aria-label="t('operations.chooseTargetFolder', { path: syncFolderLabel(editing.targetPrefix, t('operations.folderRoot')) })"
                  @click="openFolderDialog('target')">
                  <span class="truncate">{{ syncFolderLabel(editing.targetPrefix, t('operations.folderRoot')) }}</span>
                </UButton>
              </div>
            </fieldset>
          </div>
          <UFormField :label="t('operations.syncScope')" :error="scopeError || undefined">
            <URadioGroup :model-value="folderScope ? 'folders' : 'all'" :items="scopeOptions" orientation="horizontal"
              :aria-label="t('operations.syncScope')" @update:model-value="changeScope($event === 'folders')" />
            <SyncFolderPicker v-if="folderScope" class="mt-2" :model-value="editing.sourceFolders"
              :storage-id="editing.sourceStorageId" :source-prefix="editing.sourcePrefix" @update:model-value="updateFolders" />
          </UFormField>
          <div class="grid grid-cols-2 gap-2">
            <USelect
              v-model="editing.mode"
              class="min-w-0 w-full"
              icon="lucide:sliders-horizontal"
              :aria-label="t('operations.mode')"
              :title="t('operations.mode')"
              :content="selectBelow"
              :items="[
                { label: t('settings.syncIncremental'), value: 'incremental' },
                { label: t('settings.syncFull'), value: 'full' },
                { label: t('operations.transferMode'), value: 'transfer' },
              ]"
            />
            <USelect
              v-model="editing.scheduleKind"
              class="min-w-0 w-full"
              icon="lucide:calendar-clock"
              :aria-label="t('operations.schedule')"
              :title="t('operations.schedule')"
              :content="selectBelow"
              :items="[
                { label: t('settings.syncManual'), value: 'manual' },
                { label: t('settings.syncInterval'), value: 'interval' },
                { label: t('settings.syncCron'), value: 'cron' },
              ]"
            />
          </div>
          <UFormField v-if="editing.scheduleKind === 'interval'" :label="t('settings.syncEveryMinutes')">
            <UInput v-model="editing.everyMinutes" type="number" class="w-full" />
          </UFormField>
          <template v-if="editing.scheduleKind === 'cron'">
            <UFormField>
              <template #label>
                <span class="inline-flex items-center gap-1">
                  {{ t("settings.syncCron") }}
                  <InfoHint :label="t('settings.syncCron')">
                    <p class="whitespace-pre-line">{{ t("settings.syncCronHint") }}</p>
                  </InfoHint>
                </span>
              </template>
              <CronFields v-model="editing.cronExpr" @update:valid="cronValid = $event" />
              <p v-if="formTouched && cronError" class="mt-1 text-sm text-error">{{ cronError }}</p>
            </UFormField>
            <UFormField :label="t('settings.syncTimezone')">
              <UInput v-model="editing.tz" class="w-full" />
            </UFormField>
          </template>
          <details class="group rounded-md border border-default px-3 py-2">
            <summary class="flex list-none cursor-pointer items-center gap-1.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
              <Icon name="lucide:chevron-right" class="size-4 shrink-0 text-muted group-open:rotate-90" aria-hidden="true" />
              <span>{{ t("operations.advanced") }}</span>
              <span v-if="advancedChanged" class="text-xs text-muted">{{ t("operations.advancedCustomized") }}</span>
            </summary>
            <div class="mt-3 grid gap-3">
              <UFormField :label="t('operations.deletePolicy')">
                <USelect
                  v-model="editing.deletePolicy"
                  :content="selectBelow"
                  class="w-full"
                  :items="[
                    { label: t('settings.syncKeep'), value: 'keep' },
                    { label: t('settings.syncTrash'), value: 'trash' },
                    { label: t('settings.syncMirror'), value: 'mirror' },
                  ]"
                />
              </UFormField>
              <UFormField :label="t('operations.conflict')">
                <USelect
                  v-model="editing.conflict"
                  :content="selectBelow"
                  class="w-full"
                  :items="[
                    { label: t('settings.syncNewer'), value: 'newer' },
                    { label: t('settings.syncOverwrite'), value: 'overwrite' },
                    { label: t('settings.syncSkip'), value: 'skip' },
                  ]"
                />
              </UFormField>
              <UFormField :label="t('operations.includes')">
                <UInput v-model="editing.includes" class="w-full" />
              </UFormField>
              <UFormField :label="t('settings.syncExcludes')">
                <UInput v-model="editing.excludes" class="w-full" />
              </UFormField>
              <div class="grid grid-cols-2 gap-2">
                <UFormField :label="t('operations.retryCount')">
                  <UInput v-model.number="editing.retries" type="number" step="any" min="0" max="10" class="w-full" />
                </UFormField>
                <UFormField :label="t('operations.deleteThreshold')">
                  <UInput v-model.number="editing.deleteThreshold" type="number" step="any" min="0" class="w-full" />
                </UFormField>
              </div>
              <UCheckbox :model-value="editing.eventTrigger ?? editing.scheduleKind !== 'manual'"
                :label="t('operations.eventTrigger')" @update:model-value="editing.eventTrigger = $event === true" />
              <UCheckbox :model-value="editing.weeklyFullVerify" :label="t('operations.weeklyFullVerify')"
                @update:model-value="editing.weeklyFullVerify = $event === true" />
            </div>
          </details>
          <p v-if="editing.deletePolicy === 'mirror'" class="text-sm text-error">
            {{ t("settings.syncMirrorWarn") }}
          </p>
        </form>
      </template>
      <template #footer>
        <UButton color="neutral" variant="outline" type="button" @click="formOpen = false">{{ t("common.cancel") }}</UButton>
        <UButton type="submit" form="sync-job-form" color="primary" variant="solid" :loading="busy"
          :disabled="!editing.targetStorageId || editing.targetStorageId === editing.sourceStorageId || Boolean(scopeError) || (folderScope && !editing.sourceFolders.length)">
          {{ t("common.save") }}
        </UButton>
      </template>
    </UModal>
    <UModal v-model:open="folderDialogOpen" :title="t(folderKind === 'source' ? 'operations.sourcePath' : 'operations.targetPath')">
      <template #body>
        <SyncFolderPicker v-if="folderDialogOpen" :mode="folderKind" :storage-id="folderStorage"
          :initial-path="folderPrefix" @choose="chooseFolder" />
      </template>
    </UModal>
  </section>
</template>
