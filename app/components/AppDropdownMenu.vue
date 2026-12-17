<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import {
  createHoverGuard,
  findOpenSubmenuTrigger,
  getSubmenuCloseKey,
} from "~/utils/menu-submenu-toggle";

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

const hoverGuard = createHoverGuard<Element>();

function handleDocumentClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;

  const openTrigger = findOpenSubmenuTrigger<Element>(event.target);
  if (openTrigger) {
    const contentId = openTrigger.getAttribute("aria-controls");
    const content = contentId ? document.getElementById(contentId) : null;
    if (!content) return;

    event.preventDefault();
    event.stopPropagation();

    const dir =
      openTrigger.closest("[dir]")?.getAttribute("dir") ??
      document.documentElement.getAttribute("dir");
    content.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: getSubmenuCloseKey(dir),
        bubbles: true,
        cancelable: true,
      })
    );
    hoverGuard.suppress(openTrigger);
    return;
  }

  if (hoverGuard.isSuppressedTarget(event.target)) {
    hoverGuard.clear();
    return;
  }
  hoverGuard.clearIfOutside(event.target);
}

function handleDocumentPointerMove(event: PointerEvent) {
  if (
    hoverGuard.shouldSuppressMove(event.pointerType === "mouse", event.target)
  ) {
    event.stopPropagation();
    return;
  }
  hoverGuard.clearIfOutside(event.target);
}

function handleDocumentPointerOut(event: PointerEvent) {
  if (
    hoverGuard.isSuppressedTarget(event.target) &&
    !hoverGuard.isSuppressedTarget(event.relatedTarget)
  ) {
    hoverGuard.clear();
  }
}

onMounted(() => {
  document.addEventListener("click", handleDocumentClick, true);
  document.addEventListener("pointermove", handleDocumentPointerMove, true);
  document.addEventListener("pointerout", handleDocumentPointerOut, true);
});

onUnmounted(() => {
  document.removeEventListener("click", handleDocumentClick, true);
  document.removeEventListener("pointermove", handleDocumentPointerMove, true);
  document.removeEventListener("pointerout", handleDocumentPointerOut, true);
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
