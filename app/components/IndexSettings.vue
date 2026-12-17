<script setup lang="ts">
import type { IndexResult } from "~~/server/utils/index-maintenance";

type Status = { count: number; bytes: number; updatedAt: number | null; path: string };
type Progress =
  | { type: "queued" }
  | { type: "progress"; scanned: number; attempt: number }
  | { type: "result"; result: IndexResult }
  | { type: "error"; conflict: boolean };

const { t, locale } = useI18n();
const toast = useAppToast();
const { ask } = useConfirm();
const index = ref<Status>();
const result = ref<IndexResult>();
const progress = ref<string>();
const failed = ref("");
const loading = ref(false);
const busy = ref<"rebuild" | "update">();

const bytes = computed(() => {
  const size = index.value?.bytes ?? 0;
  const format = new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 });
  if (size >= 1024 ** 2) return `${format.format(size / 1024 ** 2)} MB`;
  if (size >= 1024) return `${format.format(size / 1024)} KB`;
  return `${format.format(size)} B`;
});
const updated = computed(() => index.value?.updatedAt
  ? new Intl.DateTimeFormat(locale.value, { dateStyle: "medium", timeStyle: "medium" }).format(index.value.updatedAt)
  : t("indexSettings.pending"));

async function refresh() {
  loading.value = true;
  try {
    index.value = await $fetch<Status>("/api/settings/file-index");
  } catch (error) {
    index.value = undefined;
    failed.value = actionErrorMessage(error, t("indexSettings.unavailable"), t("errors.serverBusy"));
  } finally {
    loading.value = false;
  }
}

async function opened(event: Event) {
  if ((event.target as HTMLDetailsElement).open && !busy.value) {
    failed.value = "";
    await refresh();
  }
}

async function maintain(mode: "rebuild" | "update") {
  if (busy.value) return;
  if (mode === "rebuild" && !await ask({
    title: t("indexSettings.rebuild"),
    description: t("indexSettings.confirm"),
    confirmLabel: t("indexSettings.rebuild"),
    danger: true,
  })) return;
  if (busy.value) return;
  busy.value = mode;
  result.value = undefined;
  failed.value = "";
  progress.value = t("indexSettings.queued");
  try {
    const response = await fetch("/api/settings/file-index", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode, confirmed: mode === "rebuild" }),
    });
    if (!response.ok) throw { data: await response.json().catch(() => undefined) };
    if (!response.body) throw new Error();
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += value;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const message = JSON.parse(line) as Progress;
          if (message.type === "progress") {
            progress.value = t("indexSettings.scanning", { count: message.scanned, attempt: message.attempt });
          } else if (message.type === "result") {
            result.value = message.result;
          } else if (message.type === "error") {
            failed.value = t(message.conflict ? "indexSettings.conflict" : "indexSettings.failed");
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (!result.value && !failed.value) throw new Error("Index maintenance stream ended early");
    if (result.value) {
      toast.add({ title: t("feedback.indexUpdated"), color: "success" });
      await refresh();
    }
  } catch (error) {
    failed.value = actionErrorMessage(error, t("indexSettings.failed"), t("errors.serverBusy"));
  } finally {
    if (failed.value) toast.add({ title: failed.value, color: "error" });
    progress.value = undefined;
    busy.value = undefined;
  }
}
</script>

<template>
  <details class="rounded-md border border-default px-4 py-3" @toggle="opened">
    <summary class="cursor-pointer text-sm font-medium">{{ t("indexSettings.title") }}</summary>
    <div class="mt-4 flex flex-col gap-3 text-sm">
      <p v-if="loading && !index">{{ t("indexSettings.loading") }}</p>
      <dl v-if="index" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt class="text-muted">{{ t("indexSettings.count") }}</dt><dd>{{ index.count }}</dd>
        <dt class="text-muted">{{ t("indexSettings.size") }}</dt><dd :title="`${index.bytes} B`">{{ bytes }}</dd>
        <dt class="text-muted">{{ t("indexSettings.updated") }}</dt><dd>{{ updated }}</dd>
        <dt class="text-muted">{{ t("indexSettings.location") }}</dt>
        <dd>System R2 <code class="break-all">{{ index.path }}</code></dd>
      </dl>
      <div v-if="index" class="flex flex-wrap gap-2">
        <UButton size="sm" color="neutral" variant="outline" :loading="busy === 'update'" :disabled="!!busy" @click="maintain('update')">
          {{ t("indexSettings.update") }}
        </UButton>
        <UButton size="sm" color="neutral" variant="outline" :loading="busy === 'rebuild'" :disabled="!!busy" @click="maintain('rebuild')">
          {{ t("indexSettings.rebuild") }}
        </UButton>
      </div>
      <div aria-live="polite">
        <p v-if="progress">{{ progress }}</p>
        <p v-if="result" class="text-muted">{{ t("indexSettings.result", {
          ...result, seconds: (result.durationMs / 1000).toFixed(2),
        }) }}</p>
      </div>
      <p v-if="failed" role="alert" class="text-error">{{ failed }}</p>
    </div>
  </details>
</template>
