<script>
import theme from "#build/ui/context-menu";
</script>

<script setup>
import { computed } from "vue";
import { ContextMenu, DropdownMenu } from "reka-ui/namespaced";
import { useAppConfig } from "#imports";
import { omit } from "@nuxt/ui/utils";
import { tv } from "@nuxt/ui/utils/tv";
const props = defineProps({
  dropdown: { type: Boolean, required: false },
  size: { type: null, required: false },
  items: { type: null, required: false },
  checkedIcon: { type: String, required: false },
  loadingIcon: { type: String, required: false },
  externalIcon: { type: [Boolean, String], required: false, default: true },
  content: { type: Object, required: false },
  portal: { type: [Boolean, String], required: false, skipCheck: true, default: true },
  labelKey: { type: null, required: false, default: "label" },
  disabled: { type: Boolean, required: false },
  class: { type: null, required: false },
  ui: { type: null, required: false },
  open: { type: Boolean, required: false },
  pressOpenDelay: { type: Number, required: false },
  modal: { type: Boolean, required: false, default: true }
});
const emits = defineEmits(["update:open"]);
const slots = defineSlots();
const appConfig = useAppConfig();
const menu = computed(() => props.dropdown ? DropdownMenu : ContextMenu);
const position = useFileMenuPosition();
const contentProps = computed(() => ({
  ...reserveSubmenuSpace({
    ...(props.dropdown ? { side: "bottom", align: "end", sideOffset: 8 } : {}),
    ...position.value,
    ...props.content,
  }, props.items),
}));
const normalizedItems = computed(() =>
  normalizeMenuItems(props.items, position.value)
);
function onTriggerClick(event) {
  // A long press can synthesize a click on release via pointer capture.
  if (!props.dropdown && props.open && (event.pointerType === "touch" || event.pointerType === "pen")) {
    event.preventDefault();
    event.stopPropagation();
  }
}

const proxySlots = omit(slots, ["default"]);
const ui = computed(() => tv({ extend: tv(theme), ...appConfig.ui?.contextMenu || {} })({
  size: props.size
}));
</script>

<template>
  <component
    :is="menu.Root"
    v-bind="dropdown ? { open: props.open } : {}"
    :modal="props.modal"
    @update:open="emits('update:open', $event)"
  >
    <AppContextMenuState v-if="!dropdown" :open="props.open" />
    <component
      :is="menu.Trigger"
      v-if="!!slots.default"
      as-child
      :disabled="disabled"
      :class="props.class"
      @click.capture="onTriggerClick"
    >
      <slot />
    </component>

    <AppContextMenuContent
      :class="ui.content({ class: ['max-h-(--reka-popper-available-height) max-w-(--reka-popper-available-width) z-50 w-64 origin-(--reka-popper-transform-origin)', !slots.default && props.class, props.ui?.content] })"
      :menu="menu"
      :ui="ui"
      :ui-override="props.ui"
      v-bind="contentProps"
      :items="normalizedItems"
      :portal="portal"
      :label-key="labelKey"
      :checked-icon="checkedIcon"
      :loading-icon="loadingIcon"
      :external-icon="externalIcon"
    >
      <template v-for="(_, name) in proxySlots" #[name]="slotData">
        <slot :name="name" v-bind="slotData" />
      </template>
    </AppContextMenuContent>
  </component>
</template>
