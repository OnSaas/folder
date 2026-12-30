<script setup lang="ts">
import { onClickOutside, useMediaQuery } from "@vueuse/core";
import { DESKTOP_ASIDE_QUERY } from "~/utils/aside";

const route = useRoute();
const { t } = useI18n();
const { aside, close } = useAside();
const { selected, resetSelected } = useSelected();
const searchOpen = useState("command-search-open", () => false);
const asideRef = ref(null);
const isDesktop = useMediaQuery(DESKTOP_ASIDE_QUERY);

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
      class="fixed inset-0 z-[15] bg-black/40"
      :aria-label="t('header.closeSidebar')"
      data-aside-toggle
      @click="close"
    />
    <div class="flex h-dvh min-w-0 overflow-hidden pt-14 max-sm:pt-[calc(3.5rem_+_env(safe-area-inset-top))]">
      <AppAside ref="asideRef" />
      <div
        :class="[
          '@container/content min-w-0 grow overflow-auto px-4 py-6 pb-28 transition-[margin] duration-150 ease-out md:px-8 md:pt-8 xl:pr-10 max-sm:pb-[calc(7rem_+_env(safe-area-inset-bottom))]',
          aside ? 'md:ml-(--folder-sidebar)' : 'md:ml-16',
        ]"
      >
        <slot />
      </div>
    </div>
    <AppFooter />
    <UploadQueue />
  </div>
</template>
