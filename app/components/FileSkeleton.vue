<script setup lang="ts">
import { FILE_LIST_GRID } from "~/utils/file-list";

const { dir } = defineProps<{
  dir: "row" | "col";
}>();
</script>
<template>
  <div
    :class="[
      'w-full min-w-0',
      dir === 'row'
        ? [FILE_LIST_GRID, 'min-h-11']
        : 'flex h-full flex-col overflow-hidden rounded-lg border border-default bg-elevated',
    ]"
  >
    <div :class="dir === 'col' ? 'contents' : 'flex min-w-0 items-center gap-2 sm:gap-3'">
      <USkeleton :class="dir === 'row' ? 'size-8 rounded-md' : 'h-16 w-full'" />
      <div :class="['min-w-0 flex-1 space-y-1', dir === 'col' ? 'px-2.5 py-2' : '']">
        <USkeleton class="h-4 w-2/3" />
        <USkeleton v-if="dir === 'col'" class="h-3 w-1/3" />
      </div>
    </div>
    <template v-if="dir === 'row'">
      <USkeleton class="hidden h-3 sm:block" />
      <USkeleton class="hidden h-3 sm:block" />
      <USkeleton class="hidden size-4 sm:block" />
      <USkeleton class="size-11 sm:size-8" />
    </template>
  </div>
</template>
