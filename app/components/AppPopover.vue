<script setup lang="ts">
defineOptions({ inheritAttrs: false });

const props = defineProps<{
  content?: Record<string, unknown>;
  ui?: Record<string, unknown>;
}>();

const position = useFileMenuPosition();

const popoverContent = computed(() => ({
  side: "bottom",
  align: "end",
  ...position.value,
  ...props.content,
}));

const popoverUi = computed(() => {
  const custom = props.ui ?? {};
  const content = [
    "z-50 max-h-(--reka-popper-available-height) max-w-(--reka-popper-available-width)",
    custom.content,
  ]
    .filter(Boolean)
    .join(" ");
  return { ...custom, content };
});
</script>

<template>
  <UPopover v-bind="$attrs" :content="popoverContent" :ui="popoverUi">
    <template v-for="(_, name) in $slots" #[name]="slotData">
      <slot :name="name" v-bind="slotData ?? {}" />
    </template>
  </UPopover>
</template>
