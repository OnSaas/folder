export function useClipboardFeedback() {
  const { t } = useI18n();
  const toast = useAppToast();
  const copying = ref(false);

  async function copyText(value: string) {
    if (copying.value || !value) return false;
    copying.value = true;
    try {
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        const input = document.createElement("textarea");
        input.value = value;
        input.readOnly = true;
        input.style.cssText = "position:fixed;left:-9999px";
        document.body.append(input);
        try {
          input.select();
          if (!document.execCommand("copy")) throw new Error();
        } finally {
          input.remove();
        }
      }
      toast.add({ title: t("settings.copied"), color: "success" });
      return true;
    } catch {
      toast.add({ title: t("feedback.copyFailed"), color: "error" });
      return false;
    } finally {
      copying.value = false;
    }
  }

  return { copyText, copying };
}
