<script setup lang="ts">
const { t } = useI18n();
const { toasts, remove } = useToast();
const current = computed(() => toasts.value[0] || null);
const runAction = async (id: string, action?: { onClick: () => void | Promise<void> }) => {
  remove(id);
  if (!action) return;
  try {
    await action.onClick();
  } catch {
    // The action reports its own failure through the toast channel.
  }
};
const dotClass = computed(() => {
  switch (current.value?.color) {
    case "success":
      return "bg-success";
    case "error":
      return "bg-error";
    case "warning":
      return "bg-warning";
    case "info":
      return "bg-info";
    case "secondary":
      return "bg-secondary";
    case "neutral":
      return "bg-inverted";
    default:
      return "bg-primary";
  }
});
</script>

<template>
  <div class="pointer-events-none fixed inset-x-0 bottom-3 z-[100] flex justify-center px-4 max-sm:bottom-[calc(0.75rem_+_env(safe-area-inset-bottom))]">
    <div
      v-if="current"
      role="status"
      aria-live="polite"
      data-toast-bar
      class="pointer-events-auto flex h-9 max-w-full items-center gap-2 rounded-full border border-default bg-elevated pl-3 pr-1.5 text-xs shadow-md max-sm:h-auto max-sm:min-h-11">
    >
      <span class="size-1.5 shrink-0 rounded-full" :class="dotClass" />
      <span class="min-w-0 truncate font-medium text-highlighted">{{ current.title }}</span>
      <span v-if="current.description" class="hidden min-w-0 truncate text-muted sm:inline">
        {{ current.description }}
      </span>
      <button
        v-if="current.action"
        type="button"
        class="inline-flex h-6 shrink-0 items-center rounded-full px-2 font-medium text-primary hover:bg-muted max-sm:min-h-11 max-sm:min-w-11"
        @click="runAction(current.id, current.action)"
      >
        {{ current.action.label }}
      </button>
      <button
        type="button"
        class="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted hover:bg-muted hover:text-default max-sm:min-h-11 max-sm:min-w-11"
        :aria-label="t('common.close')"
        @click="remove(current.id)"
      >
        <Icon name="lucide:x" class="size-3" />
      </button>
    </div>
  </div>
</template>
