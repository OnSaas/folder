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
const toast = useAppToast();
const { data, error: loadError } = useFetch<Policy>("/api/user/sync-defaults", { lazy: true });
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
const cronValid = ref(true);
const cronError = computed(() => editing.value.scheduleKind === "cron" && !cronValid.value
  ? t("settings.syncCronInvalid") : "");

const modeLabel = (mode?: string) => t(mode === "full" ? "settings.syncFull" : "settings.syncIncremental");
const deleteLabel = (value?: string) =>
  t(value === "mirror" ? "settings.syncMirror" : value === "trash" ? "settings.syncTrash" : "settings.syncKeep");
const scheduleLabel = (policy?: Policy | null) => {
  if (!policy || policy.scheduleKind === "manual") return t("settings.syncManual");
  if (policy.scheduleKind === "interval") return t("settings.everyMinutesValue", { n: policy.everyMinutes });
  return t("settings.syncCron");
};
const summary = computed(() => {
  const policy = data.value;
  return [modeLabel(policy?.mode), deleteLabel(policy?.deletePolicy), scheduleLabel(policy)].join(" · ");
});

function openForm() {
  const policy = data.value;
  editing.value = policy ? { ...blank(), ...policy, tz: policy.tz || browserTz() } : blank();
  cronValid.value = true;
  formOpen.value = true;
}

async function save() {
  if (saving.value) return;
  if (cronError.value) {
    toast.add({ title: cronError.value, color: "error" });
    return;
  }
  saving.value = true;
  try {
    data.value = await $fetch<Policy>("/api/user/sync-defaults", { method: "PUT", body: editing.value });
    formOpen.value = false;
    toast.add({ title: t("settings.syncDefaultsSaved"), color: "success" });
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="space-y-4">
    <SectionTitle icon="lucide:sliders-horizontal" :title="t('settings.sectionSync')">
      <InfoHint :label="t('settings.syncDefaultsInfo')">{{ t("settings.syncDefaultsHelp") }}</InfoHint>
    </SectionTitle>

    <p v-if="loadError" role="alert" class="text-sm text-error">{{ actionErrorMessage(loadError, t("errors.generic"), t("errors.serverBusy")) }}</p>
    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="grid h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3">
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-2">
            <Icon name="lucide:sliders-horizontal" class="size-4 shrink-0 text-muted" />
            <span class="truncate text-sm font-medium">{{ t("settings.defaultPolicy") }}</span>
          </div>
          <p class="truncate text-xs text-muted" :title="data?.scheduleKind === 'cron' ? data.cronExpr : summary">{{ summary }}</p>
        </div>
        <AppDropdownMenu
          :items="[{ label: t('operations.edit'), onSelect: openForm }]"
        >
          <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
        </AppDropdownMenu>
      </li>
    </ul>

    <UModal v-model:open="formOpen" :title="t('settings.defaultPolicy')">
      <template #body>
        <form id="sync-defaults-form" class="grid gap-3" @submit.prevent="save">
          <UFormField :label="t('operations.mode')">
            <USelect
              v-model="editing.mode"
              class="w-full"
              :items="[
                { label: t('settings.syncIncremental'), value: 'incremental' },
                { label: t('settings.syncFull'), value: 'full' },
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
              <p v-if="cronError" class="mt-1 text-sm text-error">{{ cronError }}</p>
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
          <p v-if="editing.deletePolicy === 'mirror'" class="text-sm text-error">{{ t("settings.syncMirrorWarn") }}</p>
        </form>
      </template>
      <template #footer>
        <UButton color="neutral" variant="outline" type="button" @click="formOpen = false">{{ t("common.cancel") }}</UButton>
        <UButton type="submit" form="sync-defaults-form" color="primary" variant="solid" :loading="saving">{{ t("common.save") }}</UButton>
      </template>
    </UModal>
  </div>
</template>
