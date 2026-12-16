<script setup lang="ts">
import {
  AUTOCLEAN_COUNT_MAX,
  AUTOCLEAN_COUNT_MIN,
  AUTOCLEAN_DAYS_MAX,
  AUTOCLEAN_DAYS_MIN,
  DEFAULT_AUTOCLEAN_SETTINGS,
  formatStorageSize,
  parseAutocleanSettings,
  type TrashPreview,
} from "~~/shared/utils/autoclean";

const { t, locale } = useI18n();
const toast = useToast();
const saving = ref(false);
const loading = ref(true);
const previewing = ref(false);
const error = ref("");
const preview = ref<TrashPreview | null>(null);

const form = reactive({
  logsEnabled: DEFAULT_AUTOCLEAN_SETTINGS.logsEnabled,
  logKeepCount: String(DEFAULT_AUTOCLEAN_SETTINGS.logKeepCount),
  logKeepDays: String(DEFAULT_AUTOCLEAN_SETTINGS.logKeepDays),
  trashEnabled: DEFAULT_AUTOCLEAN_SETTINGS.trashEnabled,
  trashDays: String(DEFAULT_AUTOCLEAN_SETTINGS.trashDays),
});

const formatWhen = (timestamp: number) =>
  new Intl.DateTimeFormat(locale.value, { dateStyle: "medium", timeStyle: "short" }).format(timestamp);

const summary = computed(() => {
  if (!preview.value) return "";
  return t("autoclean.previewSummary", {
    count: preview.value.count,
    files: preview.value.files,
    size: formatStorageSize(preview.value.bytes),
  });
});

function payload() {
  return parseAutocleanSettings({
    logsEnabled: form.logsEnabled,
    logKeepCount: Number(form.logKeepCount),
    logKeepDays: Number(form.logKeepDays),
    trashEnabled: form.trashEnabled,
    trashDays: Number(form.trashDays),
  });
}

async function loadPreview() {
  const days = Number(form.trashDays);
  if (!Number.isInteger(days) || days < AUTOCLEAN_DAYS_MIN || days > AUTOCLEAN_DAYS_MAX) {
    error.value = t("autoclean.invalid");
    preview.value = null;
    return;
  }
  previewing.value = true;
  error.value = "";
  try {
    const result = await $fetch<TrashPreview>("/api/user/autoclean/preview", {
      method: "POST",
      body: { trashDays: days },
    });
    if (Number(form.trashDays) !== days) return;
    preview.value = result;
  } catch {
    error.value = t("errors.generic");
  } finally {
    previewing.value = false;
  }
}

function onTrash(enabled: boolean) {
  form.trashEnabled = enabled;
  if (enabled) void loadPreview();
}

watch(() => form.trashDays, () => {
  preview.value = null;
});

async function save() {
  const next = payload();
  if (!next) {
    error.value = t("autoclean.invalid");
    return;
  }
  saving.value = true;
  error.value = "";
  try {
    const saved = await $fetch<typeof next>("/api/user/autoclean", { method: "PUT", body: next });
    form.logsEnabled = saved.logsEnabled;
    form.logKeepCount = String(saved.logKeepCount);
    form.logKeepDays = String(saved.logKeepDays);
    form.trashEnabled = saved.trashEnabled;
    form.trashDays = String(saved.trashDays);
    toast.add({ title: t("common.success"), color: "success" });
  } catch {
    error.value = t("autoclean.invalid");
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  try {
    const saved = await $fetch<typeof DEFAULT_AUTOCLEAN_SETTINGS>("/api/user/autoclean");
    form.logsEnabled = saved.logsEnabled;
    form.logKeepCount = String(saved.logKeepCount);
    form.logKeepDays = String(saved.logKeepDays);
    form.trashEnabled = saved.trashEnabled;
    form.trashDays = String(saved.trashDays);
    if (saved.trashEnabled) await loadPreview();
  } catch {
    error.value = t("errors.generic");
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4">
    <h2 class="text-base font-medium">{{ t("autoclean.title") }}</h2>
    <p class="text-sm text-muted">{{ t("autoclean.intro") }}</p>
    <p v-if="loading" class="text-sm text-muted">{{ t("common.loading") }}</p>

    <h3 class="text-sm font-medium">{{ t("autoclean.logs") }}</h3>
    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="flex min-h-14 items-center justify-between gap-3 px-4 py-3">
        <span class="text-sm">{{ t("autoclean.logsSwitch") }}</span>
        <USwitch
          :model-value="form.logsEnabled"
          :aria-label="t('autoclean.logsSwitch')"
          :disabled="loading || saving"
          @update:model-value="form.logsEnabled = Boolean($event)"
        />
      </li>
      <li class="flex min-h-14 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <span class="text-sm">{{ t("autoclean.count") }}</span>
        <UInput
          v-model="form.logKeepCount"
          type="number"
          inputmode="numeric"
          :min="AUTOCLEAN_COUNT_MIN"
          :max="AUTOCLEAN_COUNT_MAX"
          class="w-full sm:w-36"
          :aria-label="t('autoclean.count')"
        />
      </li>
      <li class="flex min-h-14 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <span class="text-sm">{{ t("autoclean.days") }}</span>
        <UInput
          v-model="form.logKeepDays"
          type="number"
          inputmode="numeric"
          :min="AUTOCLEAN_DAYS_MIN"
          :max="AUTOCLEAN_DAYS_MAX"
          class="w-full sm:w-36"
          :aria-label="t('autoclean.days')"
        />
      </li>
    </ul>
    <p class="text-xs text-muted">{{ t("autoclean.countHint") }} · {{ t("autoclean.daysHint") }}</p>
    <p class="text-sm text-muted">{{ t("autoclean.logsHelp") }}</p>

    <h3 class="text-sm font-medium">{{ t("autoclean.trash") }}</h3>
    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="flex min-h-14 items-center justify-between gap-3 px-4 py-3">
        <span class="text-sm">{{ t("autoclean.trashSwitch") }}</span>
        <USwitch
          :model-value="form.trashEnabled"
          :aria-label="t('autoclean.trashSwitch')"
          :disabled="loading || saving"
          @update:model-value="onTrash(Boolean($event))"
        />
      </li>
      <li class="flex min-h-14 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <span class="text-sm">{{ t("autoclean.trashDays") }}</span>
        <UInput
          v-model="form.trashDays"
          type="number"
          inputmode="numeric"
          :min="AUTOCLEAN_DAYS_MIN"
          :max="AUTOCLEAN_DAYS_MAX"
          class="w-full sm:w-36"
          :aria-label="t('autoclean.trashDays')"
        />
      </li>
    </ul>
    <p class="text-sm text-muted">{{ t("autoclean.trashHelp") }}</p>
    <p v-if="form.trashEnabled && preview" class="text-sm">{{ t("autoclean.enableWarn", { count: preview.count, size: formatStorageSize(preview.bytes) }) }}</p>

    <div class="flex flex-wrap gap-2">
      <UButton type="button" color="neutral" variant="outline" :loading="previewing" :disabled="loading" @click="loadPreview">
        {{ t("autoclean.preview") }}
      </UButton>
      <UButton type="button" color="primary" variant="solid" :loading="saving" :disabled="loading" @click="save">
        {{ t("common.save") }}
      </UButton>
    </div>
    <p class="text-sm text-muted">{{ t("autoclean.later") }}</p>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>

    <div v-if="preview" class="flex min-w-0 flex-col gap-2">
      <p class="text-sm">{{ summary }}</p>
      <p class="text-xs text-muted">{{ t("autoclean.previewSafe") }}</p>
      <p v-if="!preview.items.length" class="rounded-md border border-default p-4 text-sm text-muted">{{ t("autoclean.previewEmpty") }}</p>
      <ul v-else class="max-h-64 divide-y divide-default overflow-auto rounded-md border border-default">
        <li v-for="item in preview.items" :key="item.id" class="flex min-w-0 flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <span class="min-w-0 text-sm break-all">{{ item.name }}</span>
          <span class="shrink-0 text-xs text-muted">
            <time :datetime="new Date(item.deletedAt).toISOString()">{{ formatWhen(item.deletedAt) }}</time>
            · {{ formatStorageSize(item.size) }}
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>
