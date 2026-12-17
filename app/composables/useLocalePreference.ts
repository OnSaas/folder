export function useLocalePreference() {
  const { locale, setLocale, t } = useI18n();
  const { user } = useUserSession();
  const toast = useAppToast();
  const savingLocale = useState("saving-locale", () => false);

  async function persistLocale(code: "en" | "zh-CN") {
    if (savingLocale.value) return;
    savingLocale.value = true;
    try {
      await setLocale(code);
      if (user.value) await $fetch("/api/user/locale", { method: "POST", body: { locale: code } });
    } catch (error) {
      toast.add({
        title: t("feedback.localeFailed"),
        description: actionErrorMessage(error, "", t("errors.serverBusy")),
        color: "error",
      });
    } finally {
      savingLocale.value = false;
    }
  }

  return { locale, persistLocale, savingLocale };
}
