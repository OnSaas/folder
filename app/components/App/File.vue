<script setup lang="ts">
import { filePreview } from "~~/shared/utils/file-preview";

const props = defineProps<{ file: IFile }>();
const { t } = useI18n();
const parent = computed(() => parentFromSystemPath(props.file.path, t("navigation.home")));
const preview = computed(() => filePreview(props.file));
const downloadUrl = computed(() => `/api/files/download/${encodeURIComponent(props.file.id)}`);
const icon = computed(() => {
  const icons: Record<string, string> = fileIcons;
  return icons[preview.value.type] || fileIcons.default;
});
const previewUrl = computed(() => `${downloadUrl.value}?inline=1`);
const failed = ref(false);
const canPreview = computed(() => Boolean(preview.value.kind && !failed.value));
const tooLarge = ref(false);
const text = ref<string>();
const pdfReady = ref(false);
const notice = computed(() => {
  if (tooLarge.value || preview.value.tooLarge) return t("file.previewTooLarge");
  if (failed.value) return t("file.previewUnavailable");
});

onMounted(async () => {
  const { kind } = preview.value;
  if (kind !== "text" && kind !== "pdf") return;
  try {
    if (kind === "pdf" && !navigator.pdfViewerEnabled) throw new Error();
    const response = await fetch(previewUrl.value, kind === "pdf" ? { headers: { Range: "bytes=0-1023" } } : undefined);
    if (!response.ok) {
      tooLarge.value = response.status === 413;
      throw new Error();
    }
    if (kind === "text") {
      text.value = await response.text();
    } else {
      if (response.status !== 206) {
        await response.body?.cancel();
        throw new Error();
      }
      const prefix = await response.text();
      if (!prefix.includes("%PDF-")) throw new Error();
      pdfReady.value = true;
    }
  } catch {
    failed.value = true;
  }
});
</script>

<template>
  <Title>{{ file.name }}</Title>
  <AppMain :title="file.name" :parent="parent" :hide-title="!canPreview">
    <div
      v-if="canPreview"
      class="grid min-w-0 overflow-hidden rounded-xl border border-default bg-elevated @min-[48rem]/content:grid-cols-[minmax(0,1fr)_18rem]"
    >
      <div class="flex min-h-48 min-w-0 flex-col items-center justify-center bg-muted p-3 sm:p-5 @min-[48rem]/content:min-h-[60dvh]">
        <img
          v-if="preview.kind === 'image'"
          :src="previewUrl"
          :alt="file.name"
          class="max-h-[70dvh] max-w-full object-contain"
          @error="failed = true"
        />
        <video
          v-else-if="preview.kind === 'video'"
          :src="previewUrl"
          :aria-label="file.name"
          class="max-h-[70dvh] w-full rounded-lg bg-black"
          controls
          playsinline
          preload="metadata"
          @error="failed = true"
        />
        <audio
          v-else-if="preview.kind === 'audio'"
          :src="previewUrl"
          :aria-label="file.name"
          class="w-full max-w-lg"
          controls
          preload="metadata"
          @error="failed = true"
        />
        <iframe
          v-else-if="preview.kind === 'pdf' && pdfReady"
          :src="previewUrl"
          :title="file.name"
          class="h-[68dvh] w-full rounded-lg bg-elevated"
          @error="failed = true"
        />
        <pre
          v-else-if="preview.kind === 'text' && text !== undefined"
          tabindex="0"
          class="max-h-[68dvh] min-h-40 w-full overflow-auto whitespace-pre-wrap rounded-lg border border-default bg-elevated p-4 font-mono text-sm leading-relaxed [overflow-wrap:anywhere]"
        >{{ text }}</pre>
        <p v-else role="status" class="text-sm text-muted">{{ $t("file.previewLoading") }}</p>
      </div>
      <aside class="min-w-0 border-t border-default p-4 @min-[48rem]/content:border-t-0 @min-[48rem]/content:border-l">
        <FileInfo :file="file" :kind="preview.type" />
        <FileDownloadButton :url="downloadUrl" :name="file.name" class="mt-4" />
      </aside>
    </div>

    <div v-else class="grid min-w-0 justify-items-center py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:py-10">
      <section
        :aria-label="file.name"
        class="w-full max-w-lg min-w-0 rounded-2xl border border-default bg-elevated p-5 shadow-sm sm:p-8"
      >
        <div class="mx-auto grid size-20 place-items-center rounded-2xl bg-folder-50 dark:bg-folder-950">
          <Icon :name="icon" class="size-12" />
        </div>
        <h1 class="mt-4 text-center text-xl font-semibold text-highlighted [overflow-wrap:anywhere]">{{ file.name }}</h1>
        <p v-if="notice" role="status" class="mt-2 text-center text-sm text-muted">{{ notice }}</p>
        <div class="mt-6 rounded-xl border border-default bg-muted px-4 py-2">
          <FileInfo :file="file" :kind="preview.type" />
        </div>
        <FileDownloadButton :url="downloadUrl" :name="file.name" class="mt-6" />
      </section>
    </div>
  </AppMain>
</template>
