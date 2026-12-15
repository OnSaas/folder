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
  <div class="flex flex-col gap-4 pb-16">
    <NuxtLink
      v-if="parent"
      :to="parent.to"
      data-parent-link
      class="inline-flex max-w-full items-center gap-1 self-start text-sm text-muted hover:text-default"
      :title="parent.label"
      :aria-label="t('navigation.upTo', { name: parent.label })"
    >
      <Icon name="lucide:arrow-left" class="size-4 shrink-0" />
      <span class="truncate">{{ parent.label }}</span>
    </NuxtLink>
    <div class="flex w-full flex-wrap items-center justify-start gap-3">
      <h1
        v-if="title"
        class="text-[22px] leading-7 font-semibold tracking-tight text-highlighted"
      >
        {{ title }}
      </h1>
      <UBadge v-if="badge" size="sm" variant="subtle" color="neutral" class="shrink-0">{{ badge }}</UBadge>
      <slot name="actions" />
    </div>
    <slot />
  </div>
</template>
