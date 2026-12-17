<script setup lang="ts">
const props = defineProps<{ url: string; name: string }>();
const { t } = useI18n();
const toast = useAppToast();
const downloading = ref(false);

async function download() {
  if (downloading.value) return;
  downloading.value = true;
  try {
    const response = await fetch(props.url, { method: "HEAD" });
    if (!response.ok) throw new Error(t("file.downloadFailed"));
    // Let the browser stream the attachment straight to disk.
    const link = document.createElement("a");
    link.href = props.url;
    link.download = props.name;
    document.body.append(link);
    link.click();
    link.remove();
    toast.add({ title: t("file.downloadStarted"), color: "success" });
  } catch {
    toast.add({ title: t("file.downloadFailed"), color: "error" });
  } finally {
    downloading.value = false;
  }
}
</script>

<template>
  <UButton
    type="button"
    icon="lucide:download"
    size="lg"
    color="primary"
    variant="solid"
    class="min-h-11 w-full justify-center"
    :loading="downloading"
    @click="download"
  >
    {{ $t("file.download") }}
  </UButton>
</template>
