<script setup lang="ts">
const { dir } = defineProps<{
  dir: "row" | "col";
}>();
</script>
<template>
  <div
    :class="[
      'w-full min-w-0',
      dir === 'row'
        ? 'grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 sm:grid-cols-[minmax(0,1.5fr)_5.5rem_9rem_2.75rem] sm:px-3'
        : 'flex h-full flex-col overflow-hidden rounded-lg border border-default bg-elevated',
    ]"
  >
    <div :class="['flex min-w-0 items-center gap-2', dir === 'col' ? 'contents' : '']">
      <USkeleton :class="dir === 'row' ? 'size-8 rounded-md' : 'h-16 w-full'" />
      <div :class="['min-w-0 flex-1 space-y-1', dir === 'col' ? 'px-2.5 py-2' : '']">
        <USkeleton class="h-4 w-2/3" />
        <USkeleton v-if="dir === 'col'" class="h-3 w-1/3" />
      </div>
    </div>
    <template v-if="dir === 'row'">
      <USkeleton class="hidden h-3 sm:block" />
      <USkeleton class="hidden h-3 sm:block" />
      <USkeleton class="size-4" />
    </template>
  </div>
</template>
