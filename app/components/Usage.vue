<script setup lang="ts">
const { bucket } = useBucket();
const { t } = useI18n();
const config = useRuntimeConfig();
const limit = (config.public.storageLimitGb as number) * 1000 * 1000 * 1000;
const used = computed(() => bucket.value?.size || 0);
const usedPercentage = computed(() => (limit ? Math.min(100, (used.value / limit) * 100) : 0));
const usedText = computed(() => formatBytes(used.value));
const limitText = computed(() => formatBytes(limit));
const percentText = computed(() => formatUsagePercent(used.value, limit));
const summaryText = computed(() =>
  t("usage.summary", {
    used: usedText.value,
    limit: limitText.value,
    percent: percentText.value,
  })
);
</script>
<template>
  <div
    class="flex flex-col gap-1.5 px-1 py-1 text-xs text-muted"
    :title="summaryText"
    :aria-label="summaryText"
  >
    <div class="flex min-w-0 items-center gap-1.5">
      <Icon name="lucide:hard-drive" class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1 truncate font-medium text-default">{{ t("usage.storage") }}</span>
      <span class="shrink-0 tabular-nums">{{ percentText }}</span>
    </div>
    <div class="h-1 w-full overflow-hidden rounded-full bg-elevated" role="presentation">
      <div class="h-full rounded-full bg-(--folder-accent)" :style="{ width: `${usedPercentage}%` }" />
    </div>
    <div class="tabular-nums">{{ t("usage.usedOf", { used: usedText, limit: limitText }) }}</div>
  </div>
</template>
