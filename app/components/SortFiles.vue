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
    data-toolbar-control="sort"
    class="folder-toolbar-control flex min-w-0 flex-1 items-stretch overflow-hidden bg-default ring ring-inset ring-accented focus-within:ring-2 focus-within:ring-primary sm:flex-none"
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
        class="h-full w-9 max-sm:min-w-9! shrink-0 justify-center rounded-none border-r border-default px-0 sm:w-8 sm:[@media(pointer:coarse)]:w-11"
        @click="sort.order = sort.order === 'asc' ? 'desc' : 'asc'"
      />
    </UTooltip>
    <USelect
      v-model="sort.sortBy"
      :items="sortOptions"
      variant="none"
      :content="{ side: 'bottom', align: 'start', sideOffset: 4 }"
      class="h-full min-w-0 flex-1 rounded-none focus:ring-0 sm:w-32 sm:flex-none"
      :ui="{ base: 'h-full ps-1.5! pe-5! sm:ps-2! sm:pe-6!', trailing: 'pe-1.5 sm:pe-1.5', trailingIcon: 'size-4 sm:size-5' }"
    />
  </div>
</template>
