import Move from "~/components/Move.vue";

export const useMove = () => {
  const { t } = useI18n();
  const toast = useAppToast();
  const overlay = useOverlay();
  const modal = overlay.create(Move);

  const open = useState("move-open", () => false);
  const filesTick = useState("files-refresh-tick", () => 0);
  const loading = ref(false);
  const error = ref("");

  const moveFile = async (file: IFile, parentId: string) => {
    if (loading.value) return;
    loading.value = true;
    error.value = "";
    try {
      const data = await $fetch<{ success?: boolean }>("/api/files/move", {
        method: "POST",
        body: { file, parentId },
      });
      if (!data?.success) throw new Error();
      filesTick.value++;
      toast.add({ title: t("mount.moved"), color: "success" });
      modal.close();
    } catch (failure) {
      error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
      toast.add({ title: error.value, color: "error" });
    } finally {
      loading.value = false;
    }
  };

  const openMove = (file: IFile) => {
    if (loading.value) return;
    error.value = "";
    modal.open({
      file,
      loading,
      error,
      onSubmit: (value: string) => {
        moveFile(file, value);
      },
    });
  };
  return { open, openMove };
};
