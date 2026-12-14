<script setup lang="ts">
type Policy = {
  mode: "incremental" | "full";
  deletePolicy: "keep" | "trash" | "mirror";
  conflict: "newer" | "overwrite" | "skip";
  excludes: string;
  scheduleKind: "manual" | "interval" | "cron";
  everyMinutes: number;
  cronExpr: string;
  tz: string;
};

const { t } = useI18n();
const toast = useToast();
const { data, refresh } = await useFetch<Policy>("/api/user/backup-defaults");
const formOpen = ref(false);
const saving = ref(false);
const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const blank = (): Policy => ({
  mode: "incremental",
  deletePolicy: "keep",
  conflict: "newer",
  excludes: ".DS_Store, *.tmp",
  scheduleKind: "manual",
  everyMinutes: 60,
  cronExpr: "0 3 * * *",
  tz: browserTz(),
});
const editing = ref<Policy>(blank());

const modeLabel = (mode?: string) => t(mode === "full" ? "settings.syncFull" : "settings.syncIncremental");
const deleteLabel = (value?: string) =>
  t(value === "mirror" ? "settings.syncMirror" : value === "trash" ? "settings.syncTrash" : "settings.syncKeep");
const scheduleLabel = (policy?: Policy | null) => {
  if (!policy || policy.scheduleKind === "manual") return t("settings.syncManual");
  if (policy.scheduleKind === "interval") return t("settings.everyMinutesValue", { n: policy.everyMinutes });
  return policy.cronExpr;
};
const summary = computed(() => {
  const policy = data.value;
  return [modeLabel(policy?.mode), deleteLabel(policy?.deletePolicy), scheduleLabel(policy)].join(" · ");
});

function openForm() {
  const policy = data.value;
  editing.value = policy ? { ...blank(), ...policy, tz: policy.tz || browserTz() } : blank();
  formOpen.value = true;
}

async function save() {
  saving.value = true;
  try {
    await $fetch("/api/user/backup-defaults", { method: "PUT", body: editing.value });
    formOpen.value = false;
    toast.add({ title: t("common.success"), color: "success" });
    await refresh();
  } catch (error: any) {
    toast.add({ title: error?.data?.message || t("errors.generic"), color: "error" });
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center gap-1">
      <h3 class="text-lg font-medium">{{ t("settings.sectionSync") }}</h3>
      <UPopover>
        <UButton icon="lucide:info" color="neutral" variant="ghost" :aria-label="t('settings.backupInfo')" />
        <template #content>
          <p class="max-w-72 p-3 text-sm">{{ t("settings.backupHelp") }}</p>
        </template>
      </UPopover>
    </div>

    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="grid h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 sm:px-4">
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-2">
            <span
              tabindex="0"
              role="img"
              :aria-label="summary"
              class="size-2 shrink-0 rounded-full bg-success"
            />
            <span class="truncate text-sm font-medium">{{ t("settings.defaultPolicy") }}</span>
          </div>
          <p class="truncate text-xs text-muted" :title="summary">{{ summary }}</p>
        </div>
        <UDropdownMenu :items="[{ label: t('operations.edit'), onSelect: openForm }]">
          <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
        </UDropdownMenu>
      </li>
    </ul>

    <UModal v-model:open="formOpen" :title="t('settings.defaultPolicy')">
      <template #body>
        <form class="grid gap-3" @submit.prevent="save">
          <USelect
            v-model="editing.mode"
            :aria-label="t('operations.mode')"
            :items="[
              { label: t('settings.syncIncremental'), value: 'incremental' },
              { label: t('settings.syncFull'), value: 'full' },
            ]"
          />
          <USelect
            v-model="editing.deletePolicy"
            :aria-label="t('operations.deletePolicy')"
            :items="[
              { label: t('settings.syncKeep'), value: 'keep' },
              { label: t('settings.syncTrash'), value: 'trash' },
              { label: t('settings.syncMirror'), value: 'mirror' },
            ]"
          />
          <p v-if="editing.deletePolicy === 'mirror'" class="text-xs text-red-500">{{ t("settings.syncMirrorWarn") }}</p>
          <USelect
            v-model="editing.conflict"
            :aria-label="t('operations.conflict')"
            :items="[
              { label: t('settings.syncNewer'), value: 'newer' },
              { label: t('settings.syncOverwrite'), value: 'overwrite' },
              { label: t('settings.syncSkip'), value: 'skip' },
            ]"
          />
          <USelect
            v-model="editing.scheduleKind"
            :aria-label="t('operations.schedule')"
            :items="[
              { label: t('settings.syncManual'), value: 'manual' },
              { label: t('settings.syncInterval'), value: 'interval' },
              { label: t('settings.syncCron'), value: 'cron' },
            ]"
          />
          <UInput
            v-if="editing.scheduleKind === 'interval'"
            v-model="editing.everyMinutes"
            type="number"
            :placeholder="t('settings.syncEveryMinutes')"
          />
          <template v-if="editing.scheduleKind === 'cron'">
            <UInput v-model="editing.cronExpr" :placeholder="t('settings.syncCronExpr')" />
            <UInput v-model="editing.tz" :placeholder="t('settings.syncTimezone')" />
          </template>
          <UInput v-model="editing.excludes" :placeholder="t('settings.syncExcludes')" />
          <UButton type="submit" :loading="saving">{{ t("common.submit") }}</UButton>
        </form>
      </template>
    </UModal>
  </div>
</template>
