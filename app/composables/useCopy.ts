import Copy from "~/components/MakeCopy.vue";

export const useCopy = () => {
  const { t } = useI18n();
  const toast = useAppToast();
  const overlay = useOverlay();
  const modal = overlay.create(Copy);

  const open = useState("copy-open", () => false);
  const filesTick = useState("files-refresh-tick", () => 0);
  const loading = ref(false);
  const error = ref("");

  const copyFile = async (file: IFile, name: string) => {
    if (loading.value) return;
    loading.value = true;
    error.value = "";
    try {
      const data = await $fetch<{ id?: string }>("/api/files/copy", {
        method: "POST",
        body: { file, name },
      });
      if (!data?.id) throw new Error();
      filesTick.value++;
      toast.add({ title: t("feedback.copied"), color: "success" });
      modal.close();
    } catch (failure) {
      error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
      toast.add({ title: error.value, color: "error" });
    } finally {
      loading.value = false;
    }
  };

  const openCopy = (file: IFile) => {
    if (loading.value) return;
    error.value = "";
    modal.open({
      file,
      loading,
      error,
      onSubmit: (value: string) => {
        copyFile(file, value);
      },
    });
  };
  return { open, openCopy };
};
