import type { Ref } from "vue";

export function useFileActionsMenu(file: Ref<IFile | null | undefined>) {
  const { t } = useI18n();
  const router = useRouter();
  const { target } = useRetention();
  const { setFavorite, deleteFiles, restoreFiles, purgeFiles } = useFileActions();
  const { openMove } = useMove();
  const { openCopy } = useCopy();
  const { openRename } = useRename();
  const { selected: selectedIds, toggleSelected } = useSelected();
  const crossOpen = ref(false);
  const crossAction = ref<"copy" | "move">("copy");

  const items = computed(() => {
    const current = file.value;
    if (!current) return [];
    return fileMenuGroups(
      current,
      t,
      {
        select: () => toggleSelected(current.id),
        favorite: () => setFavorite(current.id, !current.isFavorite),
        trash: () => deleteFiles([current.id]),
        restore: () => restoreFiles([current.id]),
        purge: () => purgeFiles([current.id]),
        rename: () => openRename(current),
        copy: () => openCopy(current),
        move: () => openMove(current),
        crossCopy: () => {
          crossAction.value = "copy";
          crossOpen.value = true;
        },
        crossMove: () => {
          crossAction.value = "move";
          crossOpen.value = true;
        },
        retention: () => { target.value = { folderId: current.id, path: current.path }; },
        addSync: () => {
          router.push({ path: "/sync", query: { create: "1", source: "primary", path: current.path } });
        },
      },
      selectedIds.value.includes(current.id)
    );
  });

  return { items, crossOpen, crossAction };
}
