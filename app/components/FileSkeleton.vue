<script setup lang="ts">
const { dir } = defineProps<{
  dir: "row" | "col";
}>();
</script>
<template>
  <div
    :class="[
      'flex w-full min-w-0 overflow-hidden shadow shadow-neutral-400/20 dark:shadow-neutral-800/20',
      dir === 'row' ? 'h-24 flex-row' : 'flex-col',
    ]"
  >
    <div
      :class="[
        'relative shrink-0 overflow-hidden bg-neutral-50 dark:bg-neutral-800',
        dir === 'row' ? 'size-24' : 'aspect-square w-full',
      ]"
    >
      <USkeleton class="absolute inset-0" />
    </div>
    <div
      :class="[
        'flex min-w-0 shrink-0 items-center gap-2 bg-white dark:bg-neutral-950',
        dir === 'row' ? 'h-24 flex-1 px-4' : 'h-16 w-full px-3',
      ]"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <USkeleton class="h-4 w-2/3" />
        <USkeleton class="h-3 w-1/3" />
      </div>
      <USkeleton class="size-4 shrink-0 rounded-full" />
    </div>
  </div>
</template>
