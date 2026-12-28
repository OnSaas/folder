<script setup lang="ts">
import { FILE_LIST_GRID } from "~/utils/file-list";
const props = defineProps<{
  name: ViewMode;
  loading: boolean;
}>();

const dir = computed(() => viewModeDir(props.name));
</script>
<template>
  <div :class="['grid w-full items-stretch', name === 'list' ? 'divide-y divide-default overflow-hidden rounded-2xl border border-default bg-elevated' : 'folder-file-grid']" :aria-busy="loading">
    <div v-if="name === 'list'" :class="[FILE_LIST_GRID, 'hidden bg-muted py-2 text-xs text-muted @min-[36rem]/content:grid']">
      <span class="min-w-0 truncate pl-11 [@media(pointer:coarse)]:pl-14">{{ $t("sort.name") }}</span>
      <span class="min-w-0 truncate">{{ $t("file.size") }}</span>
      <span class="min-w-0 truncate">{{ $t("sort.modified") }}</span>
      <span class="flex justify-center" :title="$t('file.type')">
        <Icon name="lucide:shapes" class="size-3.5" aria-hidden="true" />
        <span class="sr-only">{{ $t("file.type") }}</span>
      </span>
      <span aria-hidden="true" class="w-8 [@media(pointer:coarse)]:w-11" />
    </div>
    <slot :dir="dir" />
    <template v-if="loading">
      <FileSkeleton v-for="i of 12" :key="i" :dir="dir" />
    </template>
  </div>
</template>
