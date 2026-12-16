<script setup lang="ts">
const { bucket } = useBucket();
const config = useRuntimeConfig();
const limit = (config.public.storageLimitGb as number) * 1000 * 1000 * 1000;
const used = computed(() => bucket.value?.size || 0);
const usedPercentage = computed(() => (limit ? Math.min(100, (used.value / limit) * 100) : 0));
</script>
<template>
  <div
    class="flex items-center gap-2 px-1 py-1 text-xs text-muted"
    :title="$t('usage.usedOf', { used: formatBytes(used), limit: formatBytes(limit) })"
    :aria-label="$t('usage.storage')"
  >
    <Icon name="lucide:hard-drive" class="size-3.5 shrink-0" />
    <div class="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-elevated" role="presentation">
      <div class="h-full rounded-full bg-(--folder-accent)" :style="{ width: `${usedPercentage}%` }" />
    </div>
    <span class="shrink-0 tabular-nums">{{ formatBytes(used) }}</span>
  </div>
</template>
