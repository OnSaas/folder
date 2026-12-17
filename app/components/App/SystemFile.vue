<script setup lang="ts">
const route = useRoute();
const location = useState<{ path: string; file?: IFile; error?: string }>("system-file-location");
const current = computed(() => location.value?.path === route.path ? location.value : undefined);
</script>

<template>
  <AppFiles v-if="current?.file?.type === 'folder'" :key="current.file.id" :folder="current.file" />
  <AppFile v-else-if="current?.file" :key="current.file.id" :file="current.file" />
  <AppMain v-else-if="current?.error" :title="$t('feedback.fileDetails')">
    <p role="alert" class="text-sm text-error">{{ current.error }}</p>
  </AppMain>
</template>
