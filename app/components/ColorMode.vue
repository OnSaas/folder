<script setup lang="ts">
const colorMode = useColorMode();
const { t } = useI18n();
const isDark = computed({
  get() {
    return colorMode.value === "dark";
  },
  set() {
    colorMode.preference = colorMode.value === "dark" ? "light" : "dark";
  },
});
const label = computed(() => (isDark.value ? t("theme.dark") : t("theme.light")));
</script>

<template>
  <ClientOnly v-if="!colorMode?.forced">
    <UButton
      :icon="isDark ? 'i-lucide-moon' : 'i-lucide-sun'"
      color="neutral"
      variant="ghost"
      class="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
      :aria-label="label"
      @click="isDark = !isDark"
    />

    <template #fallback>
      <div class="size-11 sm:size-9" />
    </template>
  </ClientOnly>
</template>
