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
const menuPosition = useFileMenuPosition();
const toast = useToast();
const { data, refresh } = await useFetch<Policy>("/api/user/sync-defaults");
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
  return t("settings.syncCron");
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
    await $fetch("/api/user/sync-defaults", { method: "PUT", body: editing.value });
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
    <SectionTitle icon="lucide:sliders-horizontal" :title="t('settings.sectionSync')">
      <InfoHint :label="t('settings.syncDefaultsInfo')">{{ t("settings.syncDefaultsHelp") }}</InfoHint>
    </SectionTitle>

    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="grid h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3">
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-2">
            <Icon name="lucide:sliders-horizontal" class="size-4 shrink-0 text-muted" />
            <span class="truncate text-sm font-medium">{{ t("settings.defaultPolicy") }}</span>
          </div>
          <p class="truncate text-xs text-muted" :title="data?.scheduleKind === 'cron' ? data.cronExpr : summary">{{ summary }}</p>
        </div>
        <UDropdownMenu
          :items="[{ label: t('operations.edit'), onSelect: openForm }]"
          :content="{ ...menuPosition, align: 'end' }"
          :ui="{ content: 'z-50 max-h-(--reka-popper-available-height) max-w-(--reka-popper-available-width)' }"
        >
          <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
        </UDropdownMenu>
      </li>
    </ul>

    <UModal v-model:open="formOpen" :title="t('settings.defaultPolicy')">
      <template #body>
        <form class="grid gap-3" @submit.prevent="save">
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
          <p v-if="editing.deletePolicy === 'mirror'" class="text-sm text-error">{{ t("settings.syncMirrorWarn") }}</p>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" type="button" @click="formOpen = false">{{ t("common.cancel") }}</UButton>
            <UButton type="submit" color="primary" variant="solid" :loading="saving">{{ t("common.save") }}</UButton>
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>
