<script setup lang="ts">
import { FILE_LIST_GRID } from "~/utils/file-list";

defineProps<{ dir: "row" | "col" }>();
</script>

<template>
  <div
    aria-hidden="true"
    :class="dir === 'row'
      ? [FILE_LIST_GRID, 'min-h-14']
      : 'flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-default bg-elevated'"
  >
    <div :class="dir === 'col' ? 'contents' : 'flex min-w-0 items-center gap-2 sm:gap-3'">
      <USkeleton :class="dir === 'row' ? 'size-8 rounded-md max-sm:size-11 [@media(pointer:coarse)]:size-11' : 'h-20 w-full rounded-none'" />
      <div v-if="dir === 'col'" class="px-3 py-3">
        <USkeleton class="h-5 w-1/3" />
        <div class="min-h-10 pt-1"><USkeleton class="h-4 w-2/3" /></div>
        <USkeleton class="h-5 w-1/3" />
        <div class="mt-2 flex h-[25px] items-end justify-between border-t border-default">
          <USkeleton class="h-4 w-1/3" />
          <USkeleton class="h-4 w-1/4" />
        </div>
      </div>
      <div v-else class="min-w-0 flex-1 space-y-1">
        <USkeleton class="h-4 w-2/3" />
        <USkeleton class="h-3 w-1/3 @min-[36rem]/content:hidden" />
      </div>
    </div>
    <template v-if="dir === 'row'">
      <USkeleton class="hidden h-3 @min-[36rem]/content:block" />
      <USkeleton class="hidden h-3 @min-[36rem]/content:block" />
      <USkeleton class="hidden size-4 justify-self-center @min-[36rem]/content:block" />
      <USkeleton class="size-11 sm:size-8 [@media(pointer:coarse)]:size-11" />
    </template>
  </div>
</template>
