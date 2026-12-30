<script setup lang="ts">
export type ToggleButtonItem = { label: string; value: ViewMode; icon: string };

const model = defineModel<ViewMode>();
const { t } = useI18n();

const items = computed<ToggleButtonItem[]>(() => [
  { value: "list", icon: "lucide:list", label: t("view.list") },
  { value: "grid", icon: "lucide:layout-grid", label: t("view.grid") },
]);
</script>
<template>
  <div
    role="group"
    :aria-label="$t('view.switch')"
    class="inline-flex h-[50px] shrink-0 items-stretch gap-0.5 rounded-full border border-default bg-elevated p-0.5 sm:h-8 [@media(pointer:coarse)]:min-h-[50px]!"
  >
    <UButton
      v-for="item in items"
      :key="item.value"
      :icon="item.icon"
      :color="model === item.value ? 'primary' : 'neutral'"
      :variant="model === item.value ? 'soft' : 'ghost'"
      :aria-pressed="model === item.value"
      :aria-label="item.label"
      :title="item.label"
      class="h-full rounded-full justify-center gap-1.5 px-2 max-md:min-w-11"
      @click="model = item.value"
    >
      <span class="hidden md:inline">{{ item.label }}</span>
    </UButton>
  </div>
</template>
