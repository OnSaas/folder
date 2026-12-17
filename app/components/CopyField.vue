<script setup lang="ts">
const props = defineProps<{
  label: string;
  value: string;
  displayValue?: string;
  hint?: string;
  wrap?: boolean;
}>();

const { t } = useI18n();
const { copyText, copying } = useClipboardFeedback();
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

const onCopy = async () => {
  if (!await copyText(props.value)) return;
  copied.value = true;
  if (resetTimer) clearTimeout(resetTimer);
  resetTimer = setTimeout(() => {
    copied.value = false;
  }, 2000);
};

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer);
});
</script>

<template>
  <div class="flex min-w-0 items-center gap-2 rounded-md border border-default px-3" :class="wrap ? 'min-h-14 py-2' : 'h-14'">
    <Icon name="lucide:link" class="size-4 shrink-0 text-muted" />
    <span class="w-16 shrink-0 text-xs text-muted" :class="{ truncate: !wrap }">{{ label }}</span>
    <span class="min-w-0 flex-1 select-all font-mono" :class="wrap ? 'break-all text-xs sm:text-sm' : 'truncate text-sm'" :title="value">{{ displayValue ?? value }}</span>
    <UButton
      :icon="copied ? 'lucide:check' : 'lucide:copy'"
      color="neutral"
      variant="ghost"
      size="xs"
      :aria-label="t('settings.copy')"
      :loading="copying"
      @click="onCopy"
    />
    <InfoHint v-if="hint" :label="label">{{ hint }}</InfoHint>
  </div>
</template>
