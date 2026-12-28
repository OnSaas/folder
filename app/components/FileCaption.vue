<script setup lang="ts">
defineProps<{
  dir: "row" | "col";
  name: string;
  kind: string;
  value: string;
  date: string;
  status?: string;
}>();
</script>

<template>
  <span v-if="dir === 'col'" class="flex min-h-5 min-w-0 items-center justify-between gap-1 text-xs text-muted">
    <span class="truncate">{{ kind }}</span>
    <UBadge v-if="status" size="sm" variant="subtle" color="neutral" class="max-w-[60%]">
      <span class="truncate">{{ status }}</span>
    </UBadge>
  </span>
  <span :class="dir === 'col' ? 'line-clamp-2 min-h-10' : 'block truncate'" class="wrap-anywhere text-sm font-medium leading-5 text-highlighted">
    {{ name }}
  </span>
  <span v-if="dir === 'col'" class="block truncate text-sm font-semibold text-highlighted tabular-nums">{{ value }}</span>
  <span
    class="flex min-w-0 items-center justify-between gap-1 text-xs text-muted tabular-nums"
    :class="dir === 'col' ? 'mt-2 border-t border-default pt-2' : '@min-[36rem]/content:hidden'"
  >
    <span class="truncate">{{ dir === 'col' ? $t('sort.modified') : value }}</span>
    <span class="shrink-0 text-right" :title="date">{{ date }}</span>
  </span>
</template>
