<script setup lang="ts">
import type { NavTarget } from "~/utils/folder-nav";

const props = defineProps<{
  title?: string;
  ancestors?: NavTarget[];
  pathIcon?: string;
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
    <nav v-if="ancestors?.length" :aria-label="t('navigation.breadcrumb')" class="min-w-0 overflow-x-auto">
      <ol class="flex w-max max-w-none items-center gap-2 text-sm">
        <li v-for="(ancestor, index) in ancestors" :key="ancestor.to" class="flex items-center gap-2">
          <NuxtLink
            :to="ancestor.to"
            :data-parent-link="index === ancestors.length - 1 ? '' : undefined"
            class="flex min-h-8 min-w-0 items-center gap-2 text-muted hover:text-highlighted max-sm:min-h-11"
            :title="ancestor.label"
            :aria-label="t('navigation.upTo', { name: ancestor.label })"
          >
            <Icon v-if="index === 0" :name="pathIcon || 'lucide:home'" class="size-4 shrink-0" />
            <span class="max-w-40 truncate">{{ ancestor.label }}</span>
          </NuxtLink>
          <Icon name="lucide:chevron-right" class="size-3.5 text-muted" aria-hidden="true" />
        </li>
        <li aria-current="page" :title="title" class="max-w-48 truncate font-medium text-highlighted">{{ title }}</li>
      </ol>
    </nav>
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
