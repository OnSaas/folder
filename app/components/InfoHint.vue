<script setup lang="ts">
defineProps<{ label: string }>();

const open = ref(false);

function closeOnEscape(event: KeyboardEvent) {
  if (!open.value) return;
  event.preventDefault();
  event.stopPropagation();
  open.value = false;
}
</script>

<template>
  <AppPopover v-model:open="open">
    <UButton
      type="button"
      icon="lucide:info"
      color="neutral"
      variant="ghost"
      size="xs"
      class="size-6 min-h-6 min-w-6 shrink-0 p-0"
      :aria-label="label"
      @keydown.esc="closeOnEscape"
    />
    <template #content>
      <div class="max-w-72 space-y-1 p-3 text-sm text-default">
        <slot />
      </div>
    </template>
  </AppPopover>
</template>
