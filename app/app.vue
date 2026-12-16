<script setup lang="ts">
const { locale, setLocale } = useI18n();
const { user, loggedIn } = useUserSession();
const { target: retentionTarget, rules, load } = useRetention();

useHead({
  titleTemplate: (title) =>
    !title || title === "Folder" ? "Folder" : `${title} · Folder`,
});

const mapBrowser = (lang?: string) => {
  if (!lang) return null;
  const lower = lang.toLowerCase();
  if (lower.startsWith("zh")) return "zh-CN" as const;
  if (lower.startsWith("en")) return "en" as const;
  return null;
};

onMounted(() => {
  watch(loggedIn, (authenticated, _, onCleanup) => {
    if (!authenticated) {
      rules.value = [];
      return;
    }

    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void load(controller.signal);
  }, { immediate: true });

  if (user.value?.locale) {
    setLocale(user.value.locale);
    return;
  }
  const mapped = mapBrowser(navigator.language);
  if (mapped && mapped !== locale.value) setLocale(mapped);
});

watch(
  () => user.value?.locale,
  (next) => {
    if (next && next !== locale.value) setLocale(next);
  }
);
</script>

<template>
  <UApp :toaster="null">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <RetentionDialog v-if="retentionTarget" :key="retentionTarget.folderId" :folder="retentionTarget" />
    <ConfirmDialog />
    <AppToast />
  </UApp>
</template>
