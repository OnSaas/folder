<script setup lang="ts">
const { t } = useI18n();

useSeoMeta({ title: t("navigation.storageManage") });
</script>
<template>
  <AppMain :title="t('navigation.storageManage')">
    <div class="w-full min-w-0 max-w-3xl">
      <StorageManager />
    </div>
  </AppMain>
</template>
