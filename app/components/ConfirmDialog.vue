<script setup lang="ts">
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
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" data-confirm-cancel @click="answer(false)">
          {{ pending?.cancelLabel }}
        </UButton>
        <UButton color="error" variant="solid" data-confirm-ok @click="answer(true)">
          {{ pending?.confirmLabel }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
