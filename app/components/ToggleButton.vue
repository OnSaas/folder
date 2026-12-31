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
    data-toolbar-control="view-toggle"
    :aria-label="$t('view.switch')"
    class="folder-toolbar-control folder-toolbar-toggle inline-flex shrink-0 items-stretch bg-elevated ring ring-inset ring-accented"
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
      class="h-full flex-1 justify-center gap-1.5 rounded-full px-2 sm:flex-none max-md:min-w-11 max-md:px-0"
      @click="model = item.value"
    >
      <span class="hidden md:inline">{{ item.label }}</span>
    </UButton>
  </div>
</template>
