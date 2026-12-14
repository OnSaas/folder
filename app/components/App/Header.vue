<script setup lang="ts">
const { aside, toggle } = useAside();
const { t } = useI18n();
const label = computed(() =>
  aside.value ? t("header.closeSidebar") : t("header.openSidebar")
);
</script>
<template>
  <header
    class="flex items-center gap-2 sm:gap-4 pr-4 sm:pr-18 bg-white dark:bg-neutral-950 fixed top-0 left-0 right-0 z-10 shadow-lg shadow-neutral-400/5 dark:shadow-neutral-900/5"
  >
    <Logo class="shrink-0" />
    <UTooltip
      :text="label"
      arrow
      :delay-duration="0"
      :kbds="['meta', 'B']"
    >
      <UButton
        :icon="aside ? 'lucide:x' : 'lucide:menu'"
        variant="ghost"
        size="xl"
        class="shrink-0"
        :aria-label="label"
        :aria-expanded="aside"
        aria-controls="app-aside"
        data-aside-toggle
        @click="toggle"
      />
    </UTooltip>
    <div class="min-w-0 flex-1">
      <Search />
    </div>
    <div class="flex items-center gap-1 sm:gap-2 shrink-0">
      <ProfileMenu />
    </div>
  </header>
</template>
