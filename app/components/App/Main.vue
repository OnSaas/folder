<script setup lang="ts">
import type { NavTarget } from "~/utils/folder-nav";

const props = defineProps<{
  title?: string;
  parent?: NavTarget | null;
  subtitle?: string;
  badge?: string;
  hideTitle?: boolean;
}>();

const { t } = useI18n();

useHead({
  title: computed(() => props.title || "Folder"),
});
</script>

<template>
  <div class="flex min-w-0 flex-col gap-4 pb-16">
    <NuxtLink
      v-if="parent"
      :to="parent.to"
      data-parent-link
      class="inline-flex min-w-0 max-w-full items-center gap-1 self-start text-sm text-muted hover:text-highlighted max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
      :title="parent.label"
      :aria-label="t('navigation.upTo', { name: parent.label })"
    >
      <Icon name="lucide:arrow-left" class="size-4 shrink-0" aria-hidden="true" />
      <span class="truncate">{{ parent.label }}</span>
    </NuxtLink>
    <div
      v-if="(title && !hideTitle) || badge || $slots.actions"
      class="flex w-full min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:gap-4"
    >
      <div v-if="(title && !hideTitle) || badge" class="min-w-0 max-w-full">
        <div class="flex min-w-0 items-center gap-2">
          <h1
            v-if="title && !hideTitle"
            :title="title"
            class="min-w-0 wrap-anywhere text-2xl leading-8 font-semibold tracking-tight text-highlighted md:text-3xl md:leading-9"
          >
            {{ title }}
          </h1>
          <UBadge v-if="badge" size="sm" variant="subtle" color="neutral" class="shrink-0">{{ badge }}</UBadge>
        </div>
        <p v-if="subtitle !== undefined" :title="subtitle" class="min-h-5 truncate text-sm text-muted">{{ subtitle }}</p>
      </div>
      <slot name="actions" />
    </div>
    <slot />
  </div>
</template>
