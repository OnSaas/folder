<script setup lang="ts">
import type { RetentionResult } from "~~/shared/utils/retention";

defineProps<{ result: RetentionResult; executed?: boolean }>();
const { t, locale } = useI18n();
const formatter = computed(() => new Intl.DateTimeFormat(locale.value, {
  dateStyle: "medium", timeStyle: "short",
}));
</script>

<template>
  <div class="min-w-0 space-y-2 rounded-lg border border-default bg-elevated/50 p-3" aria-live="polite">
    <p class="text-sm font-medium">
      {{ t(executed ? 'retention.runResult' : 'retention.previewResult', { kept: result.kept, count: result.count }) }}
    </p>
    <p v-if="result.failed" class="text-sm text-error">{{ t('retention.failed', { count: result.failed }) }}</p>
    <ul v-if="result.items.length" class="max-h-52 divide-y divide-default overflow-y-auto">
      <li v-for="file in result.items" :key="file.id" class="py-2">
        <p class="text-sm break-all">{{ file.name }}</p>
        <p class="text-xs text-muted">
          {{ formatter.format(file.updatedAt) }} · {{ t('retention.bytes', { size: file.size }) }}
        </p>
      </li>
    </ul>
  </div>
</template>
