<script setup lang="ts">
import { onClickOutside, useMediaQuery } from "@vueuse/core";

const route = useRoute();
const { aside, close } = useAside();
const { selected, resetSelected } = useSelected();
const { open, opened } = usePreview();
const searchOpen = useState("command-search-open", () => false);
const asideRef = ref(null);
const isDesktop = useMediaQuery("(min-width: 640px)");

// The sidebar stays open on desktop until the toggle is pressed; only the
// mobile drawer closes on an outside tap or on navigation.
const shouldClose = () => aside.value && !isDesktop.value;

onClickOutside(
  asideRef,
  () => {
    if (shouldClose()) close();
  },
  { ignore: ["[data-aside-toggle]"] }
);
watch(
  () => route.fullPath,
  () => {
    if (shouldClose()) close();
  }
);

defineShortcuts({
  meta_b: useAside().toggle,
  escape: () => {
    if (import.meta.client && document.querySelector("[role='dialog'][data-state='open']")) return;
    if (searchOpen.value) {
      searchOpen.value = false;
      return;
    }
    if (open.value) {
      open.value = false;
      opened.value = -1;
      return;
    }
    if (selected.value.length) {
      resetSelected();
      return;
    }
    if (aside.value) close();
  },
});
</script>
<template>
  <div
    class="flex flex-col justify-start min-h-screen bg-neutral-100 dark:bg-neutral-900"
  >
    <AppHeader />
    <div class="flex px-4 sm:px-18 h-screen overflow-auto relative">
      <AppAside ref="asideRef" />
      <div
        :class="[
          'py-24 grow min-w-0 transition-all duration-200 ease-in-out',
          aside ? 'sm:ml-60' : 'ml-0',
        ]"
      >
        <slot />
      </div>
    </div>
    <AppFooter />
    <UploadQueue />
  </div>
</template>
