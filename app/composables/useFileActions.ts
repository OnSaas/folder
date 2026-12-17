const deleting = ref(false);
const restoring = ref(false);
const settingFavorite = ref(false);
const purging = ref(false);

type ToastActionInput = {
  label: string;
  onClick: () => void | Promise<void>;
};

export const useFileActions = () => {
  const toast = useAppToast();
  const { t } = useI18n();
  const { ask } = useConfirm();
  const listedFiles = useState<IFile[]>("files", () => []);

  const notify = (
    title: string,
    color: "success" | "error" | "neutral" = "success",
    action?: ToastActionInput
  ) => {
    toast.add({ title, color, ...(action ? { action } : {}) });
  };

  const dropListed = (ids: string[]) => {
    listedFiles.value = omitFileIds(listedFiles.value, ids);
  };

  const restoreFiles = async (files: string[]) => {
    if (restoring.value || !files.length) return;
    restoring.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/restore`, {
        method: "POST",
        body: JSON.stringify(files),
      });
      if (data?.status === "success") {
        dropListed(files);
        notify(t("file.restored"));
      } else notify(t("errors.generic"), "error");
    } catch (err) {
      notify(actionErrorMessage(err, t("errors.generic"), t("errors.serverBusy")), "error");
    } finally {
      restoring.value = false;
    }
  };

  const deleteFiles = async (files: string[]) => {
    if (deleting.value || !files.length) return;
    const ok = await ask({
      title: t("file.moveToTrash"),
      description: t("file.trashConfirm", { count: files.length }),
      confirmLabel: t("file.moveToTrash"),
      cancelLabel: t("common.cancel"),
      danger: true,
    });
    if (!ok || deleting.value) return;
    deleting.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/delete`, {
        method: "POST",
        body: JSON.stringify(files),
      });
      if (data?.status === "success") {
        dropListed(files);
        notify(t("file.trashed"), "success", {
          label: t("common.undo"),
          onClick: () => restoreFiles(files),
        });
      } else notify(t("errors.generic"), "error");
    } catch (err) {
      notify(actionErrorMessage(err, t("errors.generic"), t("errors.serverBusy")), "error");
    } finally {
      deleting.value = false;
    }
  };

  const purgeFiles = async (files: string[]) => {
    if (purging.value || !files.length) return;
    const ok = await ask({
      title: t("file.deleteForever"),
      description: t("file.deleteForeverConfirm", { count: files.length }),
      confirmLabel: t("file.deleteForever"),
      cancelLabel: t("common.cancel"),
      danger: true,
    });
    if (!ok || purging.value) return;
    purging.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/purge`, {
        method: "POST",
        body: { ids: files },
      });
      if (data?.status === "success") {
        dropListed(files);
        notify(t("file.purged"));
      } else notify(t("errors.generic"), "error");
    } catch (err) {
      notify(actionErrorMessage(err, t("errors.generic"), t("errors.serverBusy")), "error");
    } finally {
      purging.value = false;
    }
  };

  const emptyTrash = async () => {
    if (purging.value) return;
    const ok = await ask({
      title: t("file.emptyTrash"),
      description: t("file.emptyTrashConfirm"),
      confirmLabel: t("file.emptyTrash"),
      cancelLabel: t("common.cancel"),
      danger: true,
    });
    if (!ok || purging.value) return;
    purging.value = true;
    try {
      const data = await $fetch<{ status?: string }>(`/api/files/purge`, {
        method: "POST",
        body: { all: true },
      });
      if (data?.status === "success") {
        listedFiles.value = [];
        notify(t("file.emptied"));
      } else notify(t("errors.generic"), "error");
    } catch (err) {
      notify(actionErrorMessage(err, t("errors.generic"), t("errors.serverBusy")), "error");
    } finally {
      purging.value = false;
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
    } catch (err) {
      notify(actionErrorMessage(err, t("errors.generic"), t("errors.serverBusy")), "error");
    } finally {
      settingFavorite.value = false;
    }
  };

  return {
    deleteFiles,
    deleting,
    purgeFiles,
    emptyTrash,
    purging,
    restoreFiles,
    restoring,
    downloadFile,
    setFavorite,
    settingFavorite,
  };
};
