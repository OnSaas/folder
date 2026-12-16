<script setup lang="ts">
import { onClickOutside, useMediaQuery } from "@vueuse/core";

const route = useRoute();
const { t } = useI18n();
const { aside, close } = useAside();
const { selected, resetSelected } = useSelected();
const { open, opened } = usePreview();
const searchOpen = useState("command-search-open", () => false);
const asideRef = ref(null);
const isDesktop = useMediaQuery("(min-width: 640px)");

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
  <div class="flex min-h-dvh flex-col bg-default text-default">
    <AppHeader />
    <button
      v-if="aside && !isDesktop"
      type="button"
      class="fixed inset-0 z-[7] bg-black/40"
      :aria-label="t('header.closeSidebar')"
      data-aside-toggle
      @click="close"
    />
    <div class="flex h-dvh min-w-0 overflow-hidden pt-14 max-sm:pt-[calc(3.5rem_+_env(safe-area-inset-top))]">
      <AppAside ref="asideRef" />
      <div
        :class="[
          'min-w-0 grow overflow-auto px-4 py-4 pb-28 transition-[margin] duration-150 ease-out sm:px-6 sm:py-6 max-sm:pb-[calc(7rem_+_env(safe-area-inset-bottom))]',
          aside ? 'sm:ml-56' : 'ml-0',
        ]"
      >
        <slot />
      </div>
    </div>
    <AppFooter />
    <UploadQueue />
  </div>
</template>
