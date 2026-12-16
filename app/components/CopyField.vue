<script setup lang="ts">
import { useClipboard } from "@vueuse/core";

const props = defineProps<{
  label: string;
  value: string;
  hint?: string;
  wrap?: boolean;
}>();

const { t } = useI18n();
const toast = useToast();
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;
const { copy, isSupported } = useClipboard({ legacy: true });

const fallbackCopy = (text: string) => {
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.left = "-9999px";
  document.body.appendChild(el);
  el.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(el);
  return ok;
};

const onCopy = async () => {
  try {
    if (isSupported.value) await copy(props.value);
    else if (!fallbackCopy(props.value)) return;
  } catch {
    if (!fallbackCopy(props.value)) return;
  }
  copied.value = true;
  toast.add({ title: t("settings.copied"), color: "success" });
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
  <div class="flex h-14 min-w-0 items-center gap-2 rounded-md border border-default px-3">
    <Icon name="lucide:link" class="size-4 shrink-0 text-muted" />
    <span class="w-16 shrink-0 truncate text-xs text-muted">{{ label }}</span>
    <span class="min-w-0 flex-1 select-all font-mono text-sm" :class="wrap ? 'break-all' : 'truncate'" :title="value">{{ value }}</span>
    <UButton
      :icon="copied ? 'lucide:check' : 'lucide:copy'"
      color="neutral"
      variant="ghost"
      size="xs"
      :aria-label="t('settings.copy')"
      @click="onCopy"
    />
    <InfoHint v-if="hint" :label="label">{{ hint }}</InfoHint>
  </div>
</template>
