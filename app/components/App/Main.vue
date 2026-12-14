<script setup lang="ts">
const props = defineProps<{
  title?: string;
  parent?: { label: string; to: string } | null;
  badge?: string;
}>();

const { t } = useI18n();

useHead({
  title: computed(() => props.title || "Folder"),
});
</script>
<template>
  <div class="flex flex-col gap-6 pb-48">
    <NuxtLink
      v-if="parent"
      :to="parent.to"
      data-parent-link
      class="inline-flex max-w-full items-center gap-1 self-start text-sm font-light text-neutral-600 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white"
      :title="parent.label"
      :aria-label="t('navigation.upTo', { name: parent.label })"
    >
      <Icon name="lucide:arrow-left" class="size-4 shrink-0" />
      <span class="truncate">{{ parent.label }}</span>
    </NuxtLink>
    <div class="flex justify-start items-center flex-wrap gap-4 w-full">
      <h2
        v-if="title"
        class="text-2xl text-neutral-950 dark:text-neutral-100 font-light"
      >
        {{ title }}
      </h2>
      <UBadge v-if="badge" size="xs" variant="subtle" class="shrink-0">{{ badge }}</UBadge>
      <slot name="actions" />
    </div>
    <slot />
  </div>
</template>
