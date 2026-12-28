<script setup lang="ts">
withDefaults(defineProps<{
  icon: string;
  title: string;
  as?: "h2" | "h3";
  titleId?: string;
  count?: number;
}>(), { as: "h2" });
</script>

<template>
  <div class="flex min-w-0 items-center gap-2">
    <Icon :name="icon" class="size-4 shrink-0 text-muted" />
    <component
      :is="as"
      :id="titleId"
      :class="as === 'h3' ? 'text-sm' : 'text-base'"
      class="min-w-0 truncate font-medium text-highlighted"
    >
      {{ title }}
    </component>
    <UBadge v-if="typeof count === 'number'" size="sm" color="neutral" variant="subtle">{{ count }}</UBadge>
    <slot />
  </div>
</template>
