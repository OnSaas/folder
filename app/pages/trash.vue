<script setup lang="ts">
const { t } = useI18n();
</script>
<template>
  <AppFiles :title="t('pages.trash')" endpoint="trash" />
</template>
