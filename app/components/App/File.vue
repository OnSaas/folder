<script setup lang="ts">
const { t } = useI18n();
const { file, loading, error } = useFile();
</script>
<template>
  <Title v-if="file">{{ file.name }}</Title>
  <AppMain v-if="loading || error" :title="t('feedback.fileDetails')">
    <p v-if="loading" role="status" class="text-sm text-muted">{{ t("common.loading") }}</p>
    <p v-else role="alert" class="text-sm text-error">{{ actionErrorMessage(error, t("errors.generic")) }}</p>
  </AppMain>
  <AppMain v-else-if="file" :title="file.name">
    <div class="flex min-w-0 flex-col md:h-[calc(100dvh-8rem)] md:flex-row">
      <div class="flex min-h-48 w-full min-w-0 items-center justify-center md:h-full">
        <div
          :class="[
            'relative h-full w-full',
            file?.type === 'folder' && 'size-48 md:size-96',
          ]"
        >
          <Thumbnail v-if="file" :file="file!" layout="col" />
        </div>
      </div>
      <div
        class="flex w-full min-w-0 flex-col border-t border-default bg-muted md:h-full md:w-80 md:border-t-0 md:border-l"
      >
        <div class="grow w-full overflow-auto">
          <FileInfo :file="file" />
        </div>
      </div>
    </div>
  </AppMain>
</template>
