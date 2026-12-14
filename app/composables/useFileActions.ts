const deleting = ref(false);
const restoring = ref(false);
const settingFavorite = ref(false);

export const useFileActions = () => {
  const toast = useToast();
  const { t } = useI18n();
  const { ask } = useConfirm();

  const notify = (title: string, color: "success" | "error" | "neutral" = "success") => {
    toast.clear();
    toast.add({ title, color });
  };

  const deleteFiles = async (files: string[]) => {
    if (deleting.value || !files.length) return;
    const ok = await ask({
      title: t("file.moveToTrash"),
      description: t("file.trashConfirm", { count: files.length }),
      confirmLabel: t("file.moveToTrash"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    deleting.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/delete`, {
        method: "POST",
        body: JSON.stringify(files),
      });
      if (data?.status === "success") notify(t("file.trashed"));
      else notify(t("errors.generic"), "error");
    } catch (err: any) {
      notify(err?.data?.message || t("errors.generic"), "error");
    } finally {
      deleting.value = false;
    }
  };

  const restoreFiles = async (files: string[]) => {
    if (restoring.value || !files.length) return;
    restoring.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/restore`, {
        method: "POST",
        body: JSON.stringify(files),
      });
      if (data?.status === "success") notify(t("file.restored"));
      else notify(t("errors.generic"), "error");
    } catch (err: any) {
      notify(err?.data?.message || t("errors.generic"), "error");
    } finally {
      restoring.value = false;
    }
  };

  const downloadFile = (id: string): string => {
    return `/api/files/download/${id}`;
  };

  const setFavorite = async (file: string, add: boolean) => {
    if (settingFavorite.value) return;
    settingFavorite.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/favorite`, {
        method: "POST",
        body: JSON.stringify({ file, add }),
      });
      if (data?.status === "success") {
        notify(t(add ? "file.favoriteAdded" : "file.favoriteRemoved"));
      } else {
        notify(t("errors.generic"), "error");
      }
    } catch (err: any) {
      notify(err?.data?.message || t("errors.generic"), "error");
    } finally {
      settingFavorite.value = false;
    }
  };

  return {
    deleteFiles,
    deleting,
    restoreFiles,
    restoring,
    downloadFile,
    setFavorite,
    settingFavorite,
  };
};
