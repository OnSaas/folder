<script setup lang="ts">
const { aside, toggle } = useAside();
const { t } = useI18n();
const label = computed(() =>
  aside.value ? t("header.closeSidebar") : t("header.openSidebar")
);
</script>
<template>
  <header
    class="fixed top-0 right-0 left-0 z-10 flex h-14 items-center gap-1 border-b border-default bg-elevated px-2 sm:gap-2 sm:px-4 max-sm:h-[calc(3.5rem_+_env(safe-area-inset-top))] max-sm:pt-[env(safe-area-inset-top)]"
  >
    <div class="flex shrink-0 items-center gap-1">
    <NuxtLink v-if="!aside" to="/" class="hidden items-center gap-2 font-semibold sm:flex">
      <Logo />
      Folder
    </NuxtLink>
    <UTooltip
      :text="label"
      arrow
      :delay-duration="0"
      :kbds="['meta', 'B']"
    >
      <UButton
        :icon="aside ? 'lucide:panel-left-close' : 'lucide:panel-left'"
        variant="ghost"
        color="neutral"
        class="min-h-11 min-w-11 shrink-0 sm:min-h-9 sm:min-w-9"
        :aria-label="label"
        :aria-expanded="aside"
        aria-controls="app-aside"
        data-aside-toggle
        @click="toggle"
      />
    </UTooltip>
    </div>
    <div class="flex min-w-0 flex-1 justify-center">
      <div class="w-full max-w-xl">
        <Search />
      </div>
    </div>
    <div class="flex shrink-0 items-center">
      <ColorMode />
      <ProfileMenu />
    </div>
  </header>
</template>
