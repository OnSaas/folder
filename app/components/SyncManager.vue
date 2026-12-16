<script setup lang="ts">
import type { SyncJob, SyncRun } from "~~/server/storage/types";
import { isFolderDescendant } from "~~/shared/utils/sync-scope";

const { t } = useI18n();
const route = useRoute();
const toast = useToast();
const { data: jobs, refresh } = await useFetch("/api/sync/jobs");
type JobRow = NonNullable<typeof jobs.value>[number];
const { data: storages } = await useFetch("/api/storages");
const formOpen = ref(false);
const folderScope = ref(false);
const historyOpen = ref(false);
const deleteOpen = ref(false);
const editingId = ref("");
const historyJob = ref<SyncJob>();
const deleting = ref<SyncJob>();
const runs = ref<SyncRun[]>([]);
const busy = ref(false);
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
  excludes: ".DS_Store, *.tmp",
  scheduleKind: "manual",
  everyMinutes: 60,
  cronExpr: "0 3 * * *",
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
});
const editing = ref(defaults());
const modes: Record<string, string> = {
  incremental: "settings.syncIncremental", full: "settings.syncFull", transfer: "operations.transferMode",
};
let poll: ReturnType<typeof setInterval>;
onMounted(() => { poll = setInterval(() => { if (!document.hidden && !busy.value) void refresh(); }, 5000); });
onBeforeUnmount(() => clearInterval(poll));
const choices = computed(() => (storages.value || []).map(item => ({ label: displayName(item.name), value: item.id })));
const targets = computed(() => choices.value.filter(item =>
  item.value !== editing.value.sourceStorageId &&
  storages.value?.some(storage => storage.id === item.value && !storage.readOnly && storage.enabled)
));
const storagePath = (id: string, path: string) => {
  const name = choices.value.find(item => item.value === id)?.label || t("operations.missingStorage");
  return `${name} · /${path}`;
};
const formatWhen = (value?: number) => value ? new Date(value).toLocaleString() : "—";

async function openForm(job?: SyncJob) {
  editingId.value = job?.id || "";
  const form = defaults();
  if (job) {
    Object.assign(form, {
      name: job.name, sourceStorageId: job.sourceStorageId || "primary",
      sourcePrefix: job.sourcePrefix, sourceFolders: [...(job.sourceFolders ?? [])], targetStorageId: job.targetStorageId, targetPrefix: job.targetPrefix,
      mode: job.mode, deletePolicy: job.deletePolicy, conflict: job.conflict,
      excludes: job.excludes.join(", "), scheduleKind: job.schedule.kind,
    });
    if (job.schedule.kind === "interval") form.everyMinutes = job.schedule.everyMinutes;
    if (job.schedule.kind === "cron") {
      form.cronExpr = job.schedule.expr;
      form.tz = job.schedule.tz || "UTC";
    }
  } else {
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
    } catch {
      // keep the factory defaults already on the form
    }
    if (typeof route.query.source === "string" && choices.value.some(item => item.value === route.query.source)) {
      form.sourceStorageId = route.query.source;
    }
    if (typeof route.query.path === "string") form.sourcePrefix = route.query.path;
  }
  editing.value = form;
  folderScope.value = form.sourceFolders.length > 0;
  formTouched.value = false;
  formOpen.value = true;
}

watch(() => [route.query.create, route.query.source, route.query.path], () => {
  if (route.query.create === "1") openForm();
});
onMounted(() => {
  if (route.query.create === "1") openForm();
});

async function action(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  try {
    await work();
    await refresh();
  } catch (error: any) {
    toast.add({ title: error?.data?.message || t("errors.generic"), color: "error" });
  } finally {
    busy.value = false;
  }
}

const formTouched = ref(false);
const formError = computed(() => {
  if (!formTouched.value) return "";
  if (!String(editing.value.name || "").trim()) return t("create.nameRequired");
  return "";
});
const scopeOptions = computed(() => [
  { label: t("operations.allFiles"), value: "all" },
  { label: t("operations.selectedFolders"), value: "folders" },
]);
const scopeError = computed(() => {
  const base = editing.value.sourcePrefix.replace(/^\/+|\/+$/g, "");
  return base && editing.value.sourceFolders.some(folder => folder !== base && !isFolderDescendant(folder, base))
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
  editing.value.targetStorageId = "";
  changeScope(false);
}
function save() {
  formTouched.value = true;
  if (formError.value || scopeError.value || (folderScope.value && !editing.value.sourceFolders.length)) return;
  const form = editing.value;
  const schedule = form.scheduleKind === "interval"
    ? { kind: "interval", everyMinutes: Number(form.everyMinutes) }
    : form.scheduleKind === "cron" ? { kind: "cron", expr: form.cronExpr, tz: form.tz } : { kind: "manual" };
  return action(async () => {
    await $fetch(editingId.value ? `/api/sync/jobs/${editingId.value}` : "/api/sync/jobs", {
      method: editingId.value ? "PUT" : "POST",
      body: {
        ...form, schedule,
        mirrorDeletes: form.deletePolicy !== "keep",
        excludes: form.excludes.split(",").map(item => item.trim()).filter(Boolean),
      },
    });
    formOpen.value = false;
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
    toast.add({ title: t(skipped) });
    if (historyOpen.value) await loadHistory(job);
  });
}

function actions(job: JobRow) {
  return [
    { label: t("settings.syncRun"), disabled: busy.value || !job.enabled || !!job.pausedReason || isRunning(job), onSelect: () => run(job) },
    { label: t("operations.edit"), onSelect: () => openForm(job) },
    {
      label: t(job.enabled ? "operations.disable" : "operations.enable"),
      onSelect: () => action(async () => {
        await $fetch(`/api/sync/jobs/${job.id}`, { method: "PUT", body: { enabled: !job.enabled } });
      }),
    },
    { label: t("settings.syncHistory"), onSelect: () => action(async () => {
      await loadHistory(job);
      historyJob.value = job;
      historyOpen.value = true;
    }) },
    { label: t("common.delete"), onSelect: () => { deleting.value = job; deleteOpen.value = true; } },
  ];
}

function remove() {
  return action(async () => {
    await $fetch(`/api/sync/jobs/${deleting.value?.id}`, { method: "DELETE" });
    deleteOpen.value = false;
  });
}

const isRunning = (job: { runStatus?: string }) => job.runStatus === "running" || job.runStatus === "queued";

function status(job: JobRow) {
  if (job.pausedReason) return t("operations.status.paused");
  if (!job.enabled) return t("operations.disabled");
  return t(job.runStatus ? `operations.status.${job.runStatus}` : job.failedPaths?.length ? "operations.status.failed" : "operations.enabled");
}
</script>

<template>
  <section class="min-w-0 space-y-4" aria-labelledby="sync-tasks-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="sync-tasks-heading" class="min-w-0 text-base font-medium text-highlighted">{{ t("operations.taskSection") }}</h2>
      <UButton icon="lucide:plus" color="primary" variant="solid" @click="openForm()">{{ t("common.new") }}</UButton>
    </div>

    <p v-if="!(jobs || []).length" class="text-sm text-muted">{{ t("operations.noJobs") }}</p>
    <ul v-else class="divide-y divide-default rounded-md border border-default">
      <li v-for="job in jobs || []" :key="job.id"
        class="grid min-h-16 grid-cols-[minmax(0,1fr)_5rem_auto] items-center gap-2 px-2 py-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:px-4">
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-2">
            <UTooltip :text="status(job)">
              <span tabindex="0" role="img" :aria-label="status(job)" class="size-2 shrink-0 rounded-full"
                :class="isRunning(job) ? 'bg-primary' : job.pausedReason || job.failedPaths?.length || job.runStatus === 'failed' || job.runStatus === 'partial' ? 'bg-error' : job.enabled ? 'bg-success' : 'bg-neutral-400'" />
            </UTooltip>
            <span class="truncate text-sm font-medium" :title="job.name">{{ job.name }}</span>
          </div>
          <p class="truncate text-xs text-muted"
            :title="`${storagePath(job.sourceStorageId || 'primary', job.sourcePrefix)} → ${storagePath(job.targetStorageId, job.targetPrefix)}`">
            {{ storagePath(job.sourceStorageId || "primary", job.sourcePrefix) }} → {{ storagePath(job.targetStorageId, job.targetPrefix) }}
          </p>
          <details v-if="job.sourceFolders?.length" class="text-xs text-muted">
            <summary class="cursor-pointer">{{ t('operations.folderCount', job.sourceFolders.length) }}</summary>
            <ul class="pl-3 [overflow-wrap:anywhere]">
              <li v-for="folder in job.sourceFolders" :key="folder">/{{ folder }}</li>
            </ul>
          </details>
          <p v-else class="truncate text-xs text-muted">{{ t('operations.allFiles') }}</p>
        </div>
        <div class="min-w-0 text-xs text-muted">
          <p class="truncate">{{ t(modes[job.mode]) }}</p>
          <p class="truncate" :title="formatWhen(job.lastRunAt)">{{ formatWhen(job.lastRunAt) }}</p>
        </div>
        <UDropdownMenu :items="actions(job)">
          <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
        </UDropdownMenu>
      </li>
    </ul>

    <UModal v-model:open="deleteOpen" :title="t('common.delete')" :description="deleting?.name">
      <template #footer>
        <UButton color="neutral" variant="ghost" @click="deleteOpen = false">{{ t("common.cancel") }}</UButton>
        <UButton color="error" variant="solid" :loading="busy" @click="remove">{{ t("common.delete") }}</UButton>
      </template>
    </UModal>
    <UModal v-model:open="historyOpen" :title="t('settings.syncHistory')" :description="historyJob?.name">
      <template #body>
        <p v-if="!runs.length" class="text-sm text-muted">{{ t("settings.syncNoRuns") }}</p>
        <ul v-else class="divide-y divide-default">
          <li v-for="entry in runs" :key="entry.id" class="space-y-1 py-3 text-sm">
            <div class="flex flex-wrap justify-between gap-x-2">
              <span>{{ formatWhen(entry.startedAt) }} · {{ t(`operations.status.${entry.status}`) }}</span>
              <UButton v-if="historyJob && historyJob.enabled && ['failed', 'partial', 'paused', 'cancelled'].includes(entry.status) && entry.id === runs[0]?.id"
                size="xs" variant="ghost" :loading="busy" :disabled="busy || isRunning(historyJob)" @click="run(historyJob, true)">{{ t("operations.retry") }}</UButton>
            </div>
            <p class="text-muted">{{ t("settings.syncStats", entry.stats) }}</p>
            <p v-for="(problem, index) in entry.errors" :key="index" class="break-words text-xs text-error">
              {{ [problem.path, problem.message].filter(Boolean).join(" · ") }}
            </p>
          </li>
        </ul>
      </template>
    </UModal>
    <UModal v-model:open="formOpen" :title="t(editingId ? 'operations.edit' : 'operations.addSync')" :ui="{ footer: 'justify-end' }">
      <template #body>
        <form id="sync-job-form" class="grid gap-3" @submit.prevent="save">
          <UFormField :label="t('operations.name')" :error="formError">
            <UInput v-model="editing.name" class="w-full" required @input="formTouched = true" />
          </UFormField>
          <UFormField :label="t('operations.sourcePath')">
            <USelect v-model="editing.sourceStorageId" :items="choices" class="w-full"
              @update:model-value="changeSource" />
            <UInput v-model="editing.sourcePrefix" placeholder="/" :aria-label="t('operations.sourcePath')" class="mt-1 w-full" />
          </UFormField>
          <UFormField :label="t('operations.syncScope')" :error="scopeError">
            <URadioGroup :model-value="folderScope ? 'folders' : 'all'" :items="scopeOptions" orientation="horizontal"
              @update:model-value="changeScope($event === 'folders')" />
            <SyncFolderPicker v-if="folderScope" class="mt-2" :model-value="editing.sourceFolders"
              :storage-id="editing.sourceStorageId" :source-prefix="editing.sourcePrefix" @update:model-value="updateFolders" />
          </UFormField>
          <UFormField :label="t('operations.targetPath')">
            <USelect v-model="editing.targetStorageId" :items="targets" class="w-full" />
            <UInput v-model="editing.targetPrefix" placeholder="/" :aria-label="t('operations.targetPath')" class="mt-1 w-full" />
          </UFormField>
          <UFormField :label="t('operations.mode')">
            <USelect
              v-model="editing.mode"
              class="w-full"
              :items="[
                { label: t('settings.syncIncremental'), value: 'incremental' },
                { label: t('settings.syncFull'), value: 'full' },
                { label: t('operations.transferMode'), value: 'transfer' },
              ]"
            />
          </UFormField>
          <UFormField :label="t('operations.schedule')">
            <USelect
              v-model="editing.scheduleKind"
              class="w-full"
              :items="[
                { label: t('settings.syncManual'), value: 'manual' },
                { label: t('settings.syncInterval'), value: 'interval' },
                { label: t('settings.syncCron'), value: 'cron' },
              ]"
            />
          </UFormField>
          <UFormField v-if="editing.scheduleKind === 'interval'" :label="t('settings.syncEveryMinutes')">
            <UInput v-model="editing.everyMinutes" type="number" class="w-full" />
          </UFormField>
          <template v-if="editing.scheduleKind === 'cron'">
            <UFormField :label="t('settings.syncCron')">
              <UInput v-model="editing.cronExpr" :placeholder="t('settings.syncCronExpr')" class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.syncTimezone')">
              <UInput v-model="editing.tz" class="w-full" />
            </UFormField>
          </template>
          <details class="rounded-md border border-default px-3 py-2" :open="editing.deletePolicy === 'mirror'">
            <summary class="cursor-pointer text-sm font-medium">{{ t("operations.advanced") }}</summary>
            <div class="mt-3 grid gap-3">
              <UFormField :label="t('operations.deletePolicy')">
                <USelect
                  v-model="editing.deletePolicy"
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
                  class="w-full"
                  :items="[
                    { label: t('settings.syncNewer'), value: 'newer' },
                    { label: t('settings.syncOverwrite'), value: 'overwrite' },
                    { label: t('settings.syncSkip'), value: 'skip' },
                  ]"
                />
              </UFormField>
              <UFormField :label="t('settings.syncExcludes')">
                <UInput v-model="editing.excludes" class="w-full" />
              </UFormField>
            </div>
          </details>
          <p v-if="editing.deletePolicy === 'mirror'" class="text-sm text-error">
            {{ t("settings.syncMirrorWarn") }}
          </p>
        </form>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" type="button" @click="formOpen = false">{{ t("common.cancel") }}</UButton>
        <UButton type="submit" form="sync-job-form" color="primary" variant="solid" :loading="busy"
          :disabled="!editing.targetStorageId || editing.targetStorageId === editing.sourceStorageId || Boolean(scopeError) || (folderScope && !editing.sourceFolders.length)">
          {{ t("common.save") }}
        </UButton>
      </template>
    </UModal>
  </section>
</template>
