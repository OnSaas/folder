<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <AppPopover>
    <UButton
      type="button"
      icon="lucide:info"
      color="neutral"
      variant="ghost"
      size="xs"
      class="size-6 min-h-6 min-w-6 shrink-0 p-0"
      :aria-label="label"
    />
    <template #content>
      <div class="max-w-72 space-y-1 p-3 text-sm text-default">
        <slot />
      </div>
    </template>
  </AppPopover>
</template>
