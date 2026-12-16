<script setup lang="ts">
const props = defineProps<{
  label: string;
  tone?: "ok" | "run" | "error" | "off" | "warn";
}>();

const toneClass = computed(() => {
  switch (props.tone) {
    case "ok":
      return "bg-success";
    case "run":
      return "bg-primary";
    case "error":
      return "bg-error";
    case "warn":
      return "bg-warning";
    default:
      return "bg-neutral-400";
  }
});
</script>

<template>
  <UTooltip :text="label">
    <span
      tabindex="0"
      role="img"
      :aria-label="label"
      class="size-2 shrink-0 rounded-full"
      :class="toneClass"
    />
  </UTooltip>
</template>
