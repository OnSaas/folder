import Rename from "~/components/Rename.vue";

export const useRename = () => {
  const { t } = useI18n();
  const toast = useAppToast();
  const overlay = useOverlay();
  const modal = overlay.create(Rename);

  const filesTick = useState("files-refresh-tick", () => 0);
  const loading = ref(false);
  const error = ref("");

  const renameFile = async (file: IFile, name: string) => {
    if (loading.value) return;
    loading.value = true;
    error.value = "";
    try {
      const data = await $fetch<{ status?: string }>("/api/files/rename", {
        method: "POST",
        body: { file, name },
      });
      if (data?.status !== "success") throw new Error();
      filesTick.value++;
      toast.add({ title: t("file.renamed"), color: "success" });
      modal.close();
    } catch (failure) {
      error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
      toast.add({ title: error.value, color: "error" });
    } finally {
      loading.value = false;
    }
  };

  const openRename = (file: IFile) => {
    if (loading.value) return;
    error.value = "";
    modal.open({
      file,
      loading,
      error,
      onSubmit: (value: string) => {
        renameFile(file, value);
      },
    });
  };
  return { openRename };
};
