<script setup lang="ts">
const open = ref(false);
const emit = defineEmits(["update"]);
const defaultValue = {
  drive: false,
  contentType: "",
};
const filters = ref({ ...defaultValue });
const fileTypeOptions = computed(() => {
  return Object.keys(fileIcons).map((key) => ({
    value: key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    icon: fileIcons[key],
  }));
});
const reset = () => {
  filters.value = { ...defaultValue };
  emit("update", null);
  applied.value = { ...defaultValue };
};
const onApply = () => {
  applied.value = { ...filters.value };
  emit("update", applied.value);
  open.value = false;
};
const applied = ref({ ...defaultValue });
watch(open, (visible) => {
  if (visible) filters.value = { ...applied.value };
});
const hasFilters = computed(() => {
  return Object.values(applied.value).some((value) => value);
});
</script>
<template>
  <AppPopover v-model:open="open" arrow modal :ui="{ content: 'pointer-events-auto z-50 overflow-y-auto' }">
    <UChip :show="hasFilters" inset class="h-[50px] sm:h-8 [@media(pointer:coarse)]:min-h-[50px]!">
      <UButton
        icon="lucide:filter"
        color="neutral"
        variant="outline"
        square
        class="h-[50px] w-[50px] sm:h-8 sm:w-8 [@media(pointer:coarse)]:min-h-[50px]! [@media(pointer:coarse)]:min-w-[50px]!"
        :aria-label="$t('filter.open')"
      />
    </UChip>
    <template #content>
      <Teleport to="body">
        <div
          v-if="open"
          data-filter-backdrop
          aria-hidden="true"
          class="pointer-events-auto fixed inset-0 z-40"
          @pointerdown.stop
          @click.stop="open = false"
        />
      </Teleport>
      <div class="flex w-max max-w-full flex-col gap-4 p-4">
        <USwitch v-model="filters.drive" :label="$t('filter.entireDrive')" />
        <USelect
          v-model="filters.contentType"
          :placeholder="$t('filter.fileType')"
          :portal="false"
          :items="fileTypeOptions"
          variant="outline"
        />
        <div class="flex flex-wrap items-center justify-between gap-2">
          <UButton color="primary" variant="solid" @click="onApply">
            {{ $t("common.apply") }}
          </UButton>
          <UButton color="neutral" variant="outline" @click="reset">{{ $t("common.reset") }}</UButton>
        </div>
      </div>
    </template>
  </AppPopover>
</template>
