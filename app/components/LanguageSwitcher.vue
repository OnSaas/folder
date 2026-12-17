<script setup lang="ts">
const { t } = useI18n();
const { locale, persistLocale, savingLocale } = useLocalePreference();

const options = computed(() => [
  { value: "en", label: t("language.en") },
  { value: "zh-CN", label: t("language.zhCN") },
]);

</script>

<template>
  <USelect
    :model-value="locale"
    :items="options"
    :aria-label="t('language.label')"
    size="sm"
    class="w-auto min-w-28 shrink-0 max-sm:min-h-11 max-sm:min-w-0"
    :loading="savingLocale"
    :disabled="savingLocale"
    @update:model-value="persistLocale"
  />
</template>
