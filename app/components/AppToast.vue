<script setup lang="ts">
import type { ToastColor } from "~/utils/toast";

const { t } = useI18n();
const { toasts, remove } = useAppToast();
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
const a11y = computed(() => toastA11y(current.value?.color as ToastColor | undefined));
</script>

<template>
  <Teleport to="body">
    <div class="folder-toast-placement pointer-events-none fixed inset-x-0 bottom-[calc(1.5rem_+_var(--folder-viewport-bottom,0px))] z-[100] flex justify-center px-4 max-sm:bottom-[calc(5rem_+_env(safe-area-inset-bottom)_+_var(--folder-viewport-bottom,0px))]">
      <div
        v-if="current"
        :role="a11y.role"
        :aria-live="a11y.live"
        aria-atomic="true"
        data-toast-bar
        @pointerdown.stop
        class="pointer-events-auto flex w-fit max-w-[min(28rem,100%)] items-start gap-2.5 rounded-xl border border-default bg-elevated py-2 pl-3 pr-1.5 text-sm text-highlighted shadow-md max-sm:min-h-11 max-sm:py-2.5"
      >
        <Icon
          :name="toastIcon(current.color)"
          class="mt-0.5 size-4 shrink-0"
          :class="toastIconClass(current.color)"
          aria-hidden="true"
        />
        <div class="min-w-0 flex-1 self-center">
          <p class="font-medium leading-5 break-words [overflow-wrap:anywhere]">{{ current.title }}</p>
          <p
            v-if="current.description"
            class="mt-0.5 text-xs leading-4 text-muted break-words [overflow-wrap:anywhere]"
          >
            {{ current.description }}
          </p>
        </div>
        <button
          v-if="current.action"
          type="button"
          class="inline-flex h-8 shrink-0 items-center self-center rounded-md border border-default bg-default px-2.5 font-medium text-primary hover:bg-muted max-sm:min-h-11 max-sm:min-w-11"
          @click="runAction(current.id, current.action)"
        >
          {{ current.action.label }}
        </button>
        <button
          type="button"
          class="inline-flex size-8 shrink-0 items-center justify-center self-center rounded-lg text-muted hover:bg-muted hover:text-default max-sm:min-h-11 max-sm:min-w-11"
          :aria-label="t('common.close')"
          @click="remove(current.id)"
        >
          <Icon name="lucide:x" class="size-3.5" />
        </button>
      </div>
    </div>
  </Teleport>
</template>
