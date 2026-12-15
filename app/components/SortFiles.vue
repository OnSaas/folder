<script setup lang="ts">
const { t } = useI18n();
const sort = ref({
  sortBy: "createdAt",
  order: "asc",
});
const sortOptions = computed(() => [
  { value: "name", label: t("sort.name") },
  { value: "updatedAt", label: t("sort.modified") },
  { value: "createdAt", label: t("sort.created") },
]);
const emit = defineEmits(["update"]);
watch(
  sort,
  () => {
    emit("update", sort.value);
  },
  { deep: true }
);
</script>
<template>
  <UButtonGroup class="min-w-0">
    <UTooltip :text="$t('sort.changeOrder')" arrow :delay-duration="0">
      <UButton
        :icon="
          sort.order === 'asc'
            ? 'lucide:arrow-down-wide-narrow'
            : 'lucide:arrow-up-narrow-wide'
        "
        :aria-label="$t('sort.changeOrder')"
        square
        class="h-9 w-9 sm:h-8 sm:w-8"
        @click="sort.order = sort.order === 'asc' ? 'desc' : 'asc'"
      />
    </UTooltip>
    <USelect
      v-model="sort.sortBy"
      :items="sortOptions"
      class="h-9 w-28 min-w-0 sm:h-8 sm:w-32"
    />
  </UButtonGroup>
</template>
