import type { Ref } from "vue";

export function useFileActionsMenu(file: Ref<IFile | null | undefined>) {
  const { t } = useI18n();
  const router = useRouter();
  const { target } = useRetention();
  const { setFavorite, settingFavorite, deleteFiles, deleting, restoreFiles, restoring, purgeFiles, purging } = useFileActions();
  const { openMove } = useMove();
  const { openCopy } = useCopy();
  const { openRename } = useRename();
  const { selected: selectedIds, toggleSelected } = useSelected();
  const crossOpen = ref(false);
  const crossAction = ref<"copy" | "move">("copy");

  const blocked = computed(() => deleting.value || restoring.value || settingFavorite.value || purging.value);
  const busy = ref(false);
  async function apply(work: () => Promise<void>) {
    if (busy.value || blocked.value) return;
    busy.value = true;
    try {
      await work();
    } finally {
      busy.value = false;
    }
  }
  const items = computed(() => {
    const current = file.value;
    if (!current || blocked.value) return [];
    return fileMenuGroups(
      current,
      t,
      {
        select: () => toggleSelected(current.id),
        favorite: () => apply(() => setFavorite(current.id, !current.isFavorite)),
        trash: () => apply(() => deleteFiles([current.id])),
        restore: () => apply(() => restoreFiles([current.id])),
        purge: () => apply(() => purgeFiles([current.id])),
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

  return { items, busy, blocked, crossOpen, crossAction };
}
