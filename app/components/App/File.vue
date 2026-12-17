<script setup lang="ts">
const props = defineProps<{ file: IFile }>();
const { t } = useI18n();
const parent = computed(() => parentFromSystemPath(props.file.path, t("navigation.home")));
</script>
<template>
  <Title>{{ file.name }}</Title>
  <AppMain :title="file.name" :parent="parent">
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
