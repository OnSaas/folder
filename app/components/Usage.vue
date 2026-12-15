<script setup lang="ts">
const { bucket } = useBucket();
const config = useRuntimeConfig();
const limit = (config.public.storageLimitGb as number) * 1000 * 1000 * 1000;
const used = computed(() => bucket.value?.size || 0);
const usedPercentage = computed(() => (limit ? Math.min(100, (used.value / limit) * 100) : 0));
</script>
<template>
  <div class="rounded-lg border border-default bg-elevated px-3 py-3">
    <div class="flex items-center justify-between gap-2 text-xs">
      <span class="font-medium">{{ $t("usage.storage") }}</span>
      <span class="tabular-nums text-muted">{{ Math.round(usedPercentage) }}%</span>
    </div>
    <div class="mt-2 h-1 overflow-hidden rounded-full bg-muted" role="presentation">
      <div
        class="h-full rounded-full bg-(--folder-accent)"
        :style="{ width: `${usedPercentage}%` }"
      />
    </div>
    <p class="mt-2 text-xs text-muted tabular-nums">
      {{ $t("usage.usedOf", { used: formatBytes(used), limit: formatBytes(limit) }) }}
    </p>
  </div>
</template>
