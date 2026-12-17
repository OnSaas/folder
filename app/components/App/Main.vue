<script setup lang="ts">
const props = defineProps<{
  title?: string;
  parent?: { label: string; to: string } | null;
  badge?: string;
  hideTitle?: boolean;
}>();

const { t } = useI18n();

useHead({
  title: computed(() => props.title || "Folder"),
});
</script>
<template>
  <div class="flex flex-col gap-4 pb-16">
    <NuxtLink
      v-if="parent"
      :to="parent.to"
      data-parent-link
      class="inline-flex max-w-full items-center gap-1 self-start text-sm text-muted hover:text-default max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
      :title="parent.label"
      :aria-label="t('navigation.upTo', { name: parent.label })"
    >
      <Icon name="lucide:arrow-left" class="size-4 shrink-0" />
      <span class="truncate">{{ parent.label }}</span>
    </NuxtLink>
    <div class="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
      <div v-if="(title && !hideTitle) || badge" class="flex min-w-0 max-w-full items-center gap-2">
        <h1
          v-if="title && !hideTitle"
          :title="title"
          class="min-w-0 wrap-anywhere text-lg leading-6 font-semibold tracking-tight text-highlighted sm:text-[22px] sm:leading-7"
        >
          {{ title }}
        </h1>
        <UBadge v-if="badge" size="sm" variant="subtle" color="neutral" class="shrink-0">{{ badge }}</UBadge>
      </div>
      <slot name="actions" />
    </div>
    <slot />
  </div>
</template>
