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
const toast = useAppToast();
const saving = ref(false);
const loading = ref(true);
const loaded = ref(false);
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

const formatWhen = (timestamp: number) => formatRelative(timestamp, t, locale.value);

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
  if (previewing.value || saving.value) return;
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
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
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
  if (!loaded.value || saving.value || previewing.value) return;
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
    toast.add({ title: t("autoclean.saved"), color: "success" });
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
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
    loaded.value = true;
    if (saved.trashEnabled) await loadPreview();
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4">
    <SectionTitle icon="lucide:eraser" :title="t('autoclean.title')">
      <InfoHint :label="t('autoclean.title')">
        <p>{{ t("autoclean.intro") }}</p>
        <p>{{ t("autoclean.later") }}</p>
      </InfoHint>
    </SectionTitle>
    <p v-if="loading" class="text-sm text-muted">{{ t("common.loading") }}</p>

    <SectionTitle as="h3" icon="lucide:scroll-text" :title="t('autoclean.logs')">
      <InfoHint :label="t('autoclean.logs')">{{ t("autoclean.logsHelp") }}</InfoHint>
    </SectionTitle>
    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="flex h-14 items-center gap-3 px-3">
        <Icon name="lucide:scroll-text" class="size-4 shrink-0 text-muted" />
        <span class="min-w-0 flex-1 truncate text-sm">{{ t("autoclean.logsSwitch") }}</span>
        <USwitch
          :model-value="form.logsEnabled"
          :aria-label="t('autoclean.logsSwitch')"
          :disabled="!loaded || loading || saving || previewing"
          @update:model-value="form.logsEnabled = Boolean($event)"
        />
      </li>
      <li class="flex h-14 items-center gap-3 px-3">
        <Icon name="lucide:hash" class="size-4 shrink-0 text-muted" />
        <span class="min-w-0 flex-1 truncate text-sm">{{ t("autoclean.count") }}</span>
        <UInput
          :disabled="!loaded || saving"
          v-model="form.logKeepCount"
          type="number"
          inputmode="numeric"
          :min="AUTOCLEAN_COUNT_MIN"
          :max="AUTOCLEAN_COUNT_MAX"
          class="w-24 shrink-0"
          :title="t('autoclean.countHint')"
          :aria-label="t('autoclean.count')"
        />
      </li>
      <li class="flex h-14 items-center gap-3 px-3">
        <Icon name="lucide:calendar" class="size-4 shrink-0 text-muted" />
        <span class="min-w-0 flex-1 truncate text-sm">{{ t("autoclean.days") }}</span>
        <UInput
          :disabled="!loaded || saving"
          v-model="form.logKeepDays"
          type="number"
          inputmode="numeric"
          :min="AUTOCLEAN_DAYS_MIN"
          :max="AUTOCLEAN_DAYS_MAX"
          class="w-24 shrink-0"
          :title="t('autoclean.daysHint')"
          :aria-label="t('autoclean.days')"
        />
      </li>
    </ul>

    <SectionTitle as="h3" icon="lucide:trash" :title="t('autoclean.trash')">
      <InfoHint :label="t('autoclean.trash')">{{ t("autoclean.trashHelp") }}</InfoHint>
    </SectionTitle>
    <ul class="divide-y divide-default rounded-md border border-default">
      <li class="flex h-14 items-center gap-3 px-3">
        <Icon name="lucide:trash" class="size-4 shrink-0 text-muted" />
        <span class="min-w-0 flex-1 truncate text-sm">{{ t("autoclean.trashSwitch") }}</span>
        <USwitch
          :model-value="form.trashEnabled"
          :aria-label="t('autoclean.trashSwitch')"
          :disabled="!loaded || loading || saving || previewing"
          @update:model-value="onTrash(Boolean($event))"
        />
      </li>
      <li class="flex h-14 items-center gap-3 px-3">
        <Icon name="lucide:calendar" class="size-4 shrink-0 text-muted" />
        <span class="min-w-0 flex-1 truncate text-sm">{{ t("autoclean.trashDays") }}</span>
        <UInput
          :disabled="!loaded || saving"
          v-model="form.trashDays"
          type="number"
          inputmode="numeric"
          :min="AUTOCLEAN_DAYS_MIN"
          :max="AUTOCLEAN_DAYS_MAX"
          class="w-24 shrink-0"
          :title="t('autoclean.daysHint')"
          :aria-label="t('autoclean.trashDays')"
        />
      </li>
    </ul>
    <p v-if="form.trashEnabled && preview" class="text-sm text-error">{{ t("autoclean.enableWarn", { count: preview.count, size: formatStorageSize(preview.bytes) }) }}</p>

    <div class="flex flex-wrap gap-2">
      <UButton type="button" color="neutral" variant="outline" :loading="previewing" :disabled="!loaded || loading || saving" :title="t('autoclean.previewSafe')" @click="loadPreview">
        {{ t("autoclean.preview") }}
      </UButton>
      <UButton type="button" color="primary" variant="solid" :loading="saving" :disabled="!loaded || loading || previewing" @click="save">
        {{ t("common.save") }}
      </UButton>
    </div>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>

    <div v-if="preview" class="flex min-w-0 flex-col gap-2">
      <p class="text-sm">{{ summary }}</p>
      <EmptyState v-if="!preview.items.length" icon="lucide:trash" :text="t('autoclean.previewEmpty')" />
      <ul v-else class="max-h-64 divide-y divide-default overflow-auto rounded-md border border-default">
        <li v-for="item in preview.items" :key="item.id" class="flex h-12 min-w-0 items-center gap-2 px-3">
          <Icon name="lucide:file" class="size-4 shrink-0 text-muted" />
          <span class="min-w-0 flex-1 truncate text-sm" :title="item.name">{{ item.name }}</span>
          <span class="shrink-0 text-xs text-muted tabular-nums">
            <time :datetime="new Date(item.deletedAt).toISOString()">{{ formatWhen(item.deletedAt) }}</time>
            · {{ formatStorageSize(item.size) }}
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>
