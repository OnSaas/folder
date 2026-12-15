<script setup lang="ts">
import { injectContextMenuRootContext } from "reka-ui";

const props = defineProps<{ open?: boolean }>();
const ctx = injectContextMenuRootContext();

watch(
  () => props.open,
  (value) => {
    if (value === undefined) return;
    if (ctx.open.value !== value) ctx.onOpenChange(value);
  },
  { immediate: true }
);
</script>

<template>
  <span v-if="false" />
</template>
