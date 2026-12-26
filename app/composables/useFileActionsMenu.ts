import { systemFileUrl } from "~~/shared/utils/system-file-url";
import type { Ref } from "vue";

export function useFileActionsMenu(file: Ref<IFile | null | undefined>) {
  const { t } = useI18n();
  const { downloading, downloadZip } = useZipDownload();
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
    const selected = selectedIds.value.includes(current.id);
    const batch = selected && selectedIds.value.length > 1;
    const ids = batch ? [...selectedIds.value] : [current.id];
    return fileMenuGroups(
      current,
      t,
      {
        downloading: downloading.value,
        downloadZip: () => apply(async () => { await downloadZip(ids, batch ? undefined : current.name); }),
        openFolder: () => { router.push(systemFileUrl(current.path)); },
        select: () => toggleSelected(current.id),
        favorite: () => apply(() => setFavorite(current.id, !current.isFavorite)),
        trash: () => apply(() => deleteFiles(ids)),
        restore: () => apply(() => restoreFiles(ids)),
        purge: () => apply(() => purgeFiles(ids)),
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
      selected,
      batch
    );
  });

  return { items, busy, blocked, crossOpen, crossAction };
}
