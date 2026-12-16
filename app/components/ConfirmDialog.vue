<script setup lang="ts">
const { t } = useI18n();
const { pending, answer } = useConfirm();
const open = computed({
  get: () => Boolean(pending.value),
  set: (value: boolean) => {
    if (!value) answer(false);
  },
});
</script>

<template>
  <UModal
    v-model:open="open"
    :title="pending?.title || ''"
    :description="pending?.description || ''"
    :close="false"
    :ui="{
      content: 'max-sm:inset-x-3 max-sm:top-auto max-sm:bottom-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:w-auto max-sm:max-w-none max-sm:translate-none max-sm:max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-1.5rem)] overflow-y-auto',
    }"
  >
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton color="neutral" variant="ghost" data-confirm-cancel @click="answer(false)">
          {{ pending?.cancelLabel ?? t("common.cancel") }}
        </UButton>
        <UButton :color="pending?.danger ? 'error' : 'primary'" variant="solid" data-confirm-ok @click="answer(true)">
          {{ pending?.confirmLabel ?? t("common.confirm") }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
