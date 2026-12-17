<script setup lang="ts">
const route = useRoute();
const { t } = useI18n();
const location = useState<{ path: string; file?: IFile; error?: string }>("system-file-location");
const current = computed(() => location.value?.path === route.path ? location.value : undefined);
</script>

<template>
  <AppFiles v-if="current?.file?.type === 'folder'" :key="current.file.id" :folder="current.file" />
  <AppFile v-else-if="current?.file" :key="current.file.id" :file="current.file" />
  <AppMain v-else-if="current?.error" :title="$t('feedback.fileDetails')">
    <div class="flex flex-col items-center gap-3 py-10 text-center">
      <Icon name="lucide:file-warning" class="size-8 text-muted" />
      <p role="alert" class="text-sm text-error">{{ current.error }}</p>
      <UButton to="/" color="neutral" variant="outline" icon="lucide:home" class="max-sm:min-h-11">{{ t("navigation.home") }}</UButton>
    </div>
  </AppMain>
</template>
