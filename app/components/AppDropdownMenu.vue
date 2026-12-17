<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  items?: DropdownMenuItem[][] | DropdownMenuItem[];
  content?: Record<string, unknown>;
  ui?: Record<string, unknown>;
}>();

const position = useFileMenuPosition();

const normalizedItems = computed(() =>
  normalizeMenuItems(props.items, position.value)
);

const menuContent = computed(() => ({
  side: "bottom",
  align: "end",
  ...reserveSubmenuSpace(
    {
      ...position.value,
      ...props.content,
    },
    props.items
  ),
}));

const menuUi = computed(() => {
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
  <UDropdownMenu
    v-bind="$attrs"
    :items="normalizedItems"
    :content="menuContent"
    :ui="menuUi"
  >
    <template v-for="(_, name) in $slots" #[name]="slotData">
      <slot :name="name" v-bind="slotData ?? {}" />
    </template>
  </UDropdownMenu>
</template>
