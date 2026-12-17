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
  >
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton color="neutral" variant="outline" data-confirm-cancel @click="answer(false)">
          {{ pending?.cancelLabel ?? t("common.cancel") }}
        </UButton>
        <UButton :color="pending?.danger ? 'error' : 'primary'" variant="solid" data-confirm-ok @click="answer(true)">
          {{ pending?.confirmLabel ?? t("common.confirm") }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
