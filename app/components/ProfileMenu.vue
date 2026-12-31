<script setup lang="ts">
const { t } = useI18n();
const { locale, persistLocale, savingLocale } = useLocalePreference();
const toast = useAppToast();
const signingOut = ref(false);
const { session } = useUserSession();
const colorMode = useColorMode();

const settingsTo = () => "/settings";

const languageItems = computed(() =>
  [
    { label: t("language.en"), value: "en" as const },
    { label: t("language.zhCN"), value: "zh-CN" as const },
  ].map((item) => ({
    label: item.label,
    checked: locale.value === item.value,
    onSelect: () => persistLocale(item.value),
  }))
);

const themeItems = computed(() => [
  { label: t("theme.light"), value: "light", icon: "i-lucide-sun" },
  { label: t("theme.dark"), value: "dark", icon: "i-lucide-moon" },
  { label: t("theme.system"), value: "system", icon: "i-lucide-monitor" },
].map((item) => ({
  label: item.label,
  icon: item.icon,
  checked: colorMode.preference === item.value,
  onSelect: () => {
    colorMode.preference = item.value;
  },
})));

const signOut = async () => {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    await $fetch("/api/auth/logout", { method: "POST" });
    clearNuxtData("storages");
    clearNuxtState(["storages-fetched-at", "file-list-cache", "mount-list-cache", "file-location-cache", "files"]);
    session.value = null;
    await navigateTo("/auth/signin");
    toast.add({ title: t("feedback.signedOut"), color: "success" });
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    signingOut.value = false;
  }
};

const items = computed(() => [
  [
    {
      label: t("navigation.settings"),
      icon: "i-lucide-sliders-horizontal",
      onSelect: () => navigateTo(settingsTo()),
    },
    {
      label: t("language.label"),
      icon: "i-lucide-globe",
      children: languageItems.value,
    },
    {
      label: t("theme.label"),
      icon: "i-lucide-sun-moon",
      children: themeItems.value,
    },
  ],
  [
    {
      label: t("auth.logout"),
      icon: "i-lucide-log-out",
      onSelect: signOut,
    },
  ],
]);
</script>

<template>
  <div class="relative">
    <AppDropdownMenu :items="items">
      <UButton
        icon="lucide:settings"
        variant="ghost"
        color="neutral"
        class="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
        :aria-label="t('header.account')"
        :loading="signingOut || savingLocale"
      />
    </AppDropdownMenu>
  </div>
</template>
