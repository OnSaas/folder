<script setup lang="ts">
import { DEFAULT_SORT_BY, DEFAULT_SORT_ORDER } from "../utils/file-sort";

const { t } = useI18n();
const sort = ref({
  sortBy: DEFAULT_SORT_BY,
  order: DEFAULT_SORT_ORDER,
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
  <div
    class="flex h-[50px] min-w-0 items-stretch overflow-hidden rounded-full border border-default bg-default focus-within:ring-2 focus-within:ring-inset focus-within:ring-primary sm:h-8 [@media(pointer:coarse)]:min-h-[50px]!"
  >
    <UTooltip :text="$t('sort.changeOrder')" arrow :delay-duration="0">
      <UButton
        color="neutral"
        variant="ghost"
        :icon="
          sort.order === 'asc'
            ? 'lucide:arrow-down-wide-narrow'
            : 'lucide:arrow-up-narrow-wide'
        "
        :aria-label="$t('sort.changeOrder')"
        square
        class="h-full w-11 shrink-0 rounded-none border-r border-default sm:w-8"
        @click="sort.order = sort.order === 'asc' ? 'desc' : 'asc'"
      />
    </UTooltip>
    <USelect
      v-model="sort.sortBy"
      :items="sortOptions"
      variant="none"
      class="h-full w-28 min-w-0 rounded-none focus:ring-0 sm:w-32"
      :ui="{ base: 'ps-1.5! pe-6! sm:ps-2!', trailing: 'pe-1.5' }"
    />
  </div>
</template>
