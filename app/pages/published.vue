<script setup lang="ts">
const { t } = useI18n();
</script>
<template>
  <AppFiles :title="t('pages.published')" endpoint="published" />
</template>
