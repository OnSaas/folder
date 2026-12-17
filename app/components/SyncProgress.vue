<script setup lang="ts">
import { formatBytes } from "~/utils/helper";
import { syncProgress, type SyncProgressInput } from "~/utils/sync-progress";

const props = defineProps<{ run: SyncProgressInput }>();
const { t } = useI18n();
const model = computed(() => syncProgress(props.run));

const fillClass = computed(() => {
  switch (model.value.state) {
    case "done":
      return "bg-success";
    case "failed":
      return "bg-error";
    case "cancelled":
      return "bg-neutral-400";
    default:
      return "bg-primary";
  }
});

const summary = computed(() => {
  const value = model.value;
  if (value.state === "queued") return t("operations.progressQueued");
  if (value.state === "scanning") {
    return value.discovered > 0
      ? t("operations.progressScanningFiles", { count: value.discovered })
      : t("operations.progressScanning");
  }
  const parts: string[] = [];
  if (value.percent != null) parts.push(`${value.percent}%`);
  parts.push(value.totalBytes != null
    ? t("operations.progressTransferred", { done: formatBytes(value.bytes), total: formatBytes(value.totalBytes) })
    : t("operations.progressTransferredOnly", { done: formatBytes(value.bytes) }));
  parts.push(value.totalFiles != null
    ? t("operations.progressFiles", { done: value.copied, total: value.totalFiles })
    : t("operations.progressFilesCopied", { count: value.copied }));
  if (value.failed > 0) parts.push(t("operations.progressFailed", { count: value.failed }));
  if (value.skipped > 0) parts.push(t("operations.progressSkipped", { count: value.skipped }));
  return parts.join(" · ");
});
</script>

<template>
  <div class="min-w-0">
    <div
      class="h-1 overflow-hidden rounded-full bg-muted"
      :class="model.indeterminate ? 'bar-indeterminate' : ''"
      role="progressbar"
      :aria-label="t('operations.progressLabel')"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="model.indeterminate ? undefined : model.percent ?? 0"
    >
      <div
        v-if="!model.indeterminate"
        class="h-full rounded-full transition-[width] duration-300"
        :class="fillClass"
        :style="{ width: `${model.percent ?? 0}%` }"
      />
    </div>
    <p class="mt-1 text-xs text-muted tabular-nums">{{ summary }}</p>
  </div>
</template>
