<script setup lang="ts">
const { t } = useI18n();

useSeoMeta({ title: t("navigation.webdav") });
</script>
<template>
  <AppMain :title="t('navigation.webdav')">
    <div class="w-full min-w-0 max-w-3xl">
      <DavSettings />
    </div>
  </AppMain>
</template>
