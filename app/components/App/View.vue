<script setup lang="ts">
const props = defineProps<{
  name: ViewMode;
  loading: boolean;
}>();

const gridLayout: Record<ViewMode, string> = {
  list: "grid-cols-1 gap-0 divide-y divide-default overflow-hidden rounded-lg border border-default bg-elevated",
  grid: "grid-cols-2 gap-3 p-1 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6",
};

const dir = computed(() => viewModeDir(props.name));
</script>
<template>
  <div :class="['grid w-full items-stretch', gridLayout[name]]">
    <slot :dir="dir" />
    <template v-if="loading">
      <FileSkeleton v-for="i of 12" :key="i" :dir="dir" />
    </template>
  </div>
</template>
