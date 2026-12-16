<script setup lang="ts">
const props = defineProps<{
  name: string;
  loading: boolean;
}>();
const gridLayout = {
  "grid-compact": "grid-cols-2 gap-3 p-1 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6",
  grid: "grid-cols-2 gap-3 p-1 sm:grid-cols-3 xl:grid-cols-5",
  list: "grid-cols-1 gap-0 divide-y divide-default overflow-hidden rounded-lg border border-default bg-elevated",
  table: "grid-cols-1 gap-0 divide-y divide-default overflow-hidden rounded-lg border border-default bg-elevated",
};
const dir = computed(() =>
  ["list", "table"].includes(props.name) ? "row" : ("col" as "row" | "col")
);
</script>
<template>
  <div :class="['grid w-full items-stretch', gridLayout[name as keyof typeof gridLayout]]">
    <slot :dir="dir" />
    <template v-if="loading">
      <FileSkeleton v-for="i of 12" :key="i" :dir="dir" />
    </template>
  </div>
</template>
