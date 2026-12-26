type MenuFile = {
  id: string;
  name: string;
  path: string;
  type: string;
  isFavorite?: string;
  deletedAt?: string | null;
};

type Translate = (key: string) => string;

export type FileMenuHandlers = {
  downloadZip: () => void;
  downloading?: boolean;
  openFolder: () => void;
  select: () => void;
  favorite: () => void;
  trash: () => void;
  restore: () => void;
  rename: () => void;
  copy: () => void;
  move: () => void;
  crossCopy: () => void;
  crossMove: () => void;
  addSync: () => void;
  retention?: () => void;
  purge: () => void;
};

export type FileMenuItem = {
  quick?: boolean;
  label?: string;
  icon?: string;
  color?: string;
  type?: string;
  href?: string;
  target?: string;
  disabled?: boolean;
  kbds?: string[];
  onSelect?: () => void;
  children?: FileMenuItem[];
};

export type SyncSubmenuHandlers = Pick<
  FileMenuHandlers,
  "crossCopy" | "crossMove" | "addSync"
>;

export type SyncSubmenuOptions = {
  hideMoveAcross?: boolean;
};

export function syncSubmenuItem(
  t: Translate,
  handlers: SyncSubmenuHandlers,
  options: SyncSubmenuOptions = {}
): FileMenuItem {
  return {
    label: t("operations.sync"),
    icon: "lucide:refresh-cw",
    children: [
      {
        label: t("operations.copyAcross"),
        icon: "lucide:copy",
        onSelect: handlers.crossCopy,
      },
      ...(!options.hideMoveAcross ? [{
        label: t("operations.moveAcross"),
        icon: "lucide:folder-input",
        onSelect: handlers.crossMove,
      }] : []),
      {
        label: t("operations.newSyncTask"),
        icon: "lucide:refresh-cw",
        onSelect: handlers.addSync,
      },
    ],
  };
}

export function fileMenuGroups(
  file: MenuFile,
  t: Translate,
  handlers: FileMenuHandlers,
  selected = false,
  batch = false
): FileMenuItem[][] {
  const selection: FileMenuItem = {
    label: selected ? t("file.deselect") : t("file.select"),
    icon: selected ? "lucide:square-check" : "lucide:square",
    onSelect: handlers.select,
  };

  if (file.deletedAt) {
    return [
      [
        {
          quick: true,
          label: t("file.restore"),
          icon: "lucide:undo-2",
          onSelect: handlers.restore,
        },
        {
          quick: true,
          label: t("file.deleteForever"),
          icon: "lucide:trash-2",
          color: "error",
          onSelect: handlers.purge,
        },
      ],
      ...(batch ? [[selection]] : []),
    ];
  }

  const trash: FileMenuItem = {
    quick: true,
    label: t("file.moveToTrash"),
    icon: "lucide:trash",
    color: "error",
    onSelect: handlers.trash,
  };
  const download: FileMenuItem = {
    quick: true,
    label: t("file.download"),
    icon: "lucide:download",
    disabled: handlers.downloading,
    onSelect: handlers.downloadZip,
  };
  if (batch) return [[download, trash], [selection]];

  const folder = file.type === "folder";
  const quickActions: FileMenuItem[] = [
    {
      quick: true,
      label: t("file.open"),
      icon: folder ? "lucide:folder-open" : "lucide:eye",
      ...(folder
        ? { onSelect: handlers.openFolder }
        : { href: `/preview/${file.path.split("/").map(encodeURIComponent).join("/")}`, target: "_blank" }),
    },
    {
      quick: true,
      label: t("file.rename"),
      icon: "lucide:pencil",
      onSelect: handlers.rename,
    },
    {
      quick: true,
      label: file.isFavorite ? t("file.removeFavorite") : t("file.addFavorite"),
      icon: file.isFavorite ? "lucide:star-off" : "lucide:star",
      onSelect: handlers.favorite,
    },
    ...(folder ? [download] : [{
      quick: true,
      label: t("file.download"),
      icon: "lucide:download",
      href: `/api/files/download/${file.id}`,
      target: "_blank",
    }]),
    trash,
  ];

  const details: FileMenuItem[] = [
    ...(!folder ? [{
      label: t("file.openWith"),
      icon: "lucide:external-link",
      children: [{
        label: t("file.editor"),
        icon: "i-lucide-monitor",
        disabled: true,
      }],
    }] : []),
    selection,
    ...(!folder ? [{
      label: t("file.makeCopy"),
      icon: "lucide:copy",
      kbds: ["meta", "D"],
      onSelect: handlers.copy,
    }] : []),
    {
      label: t("file.moveTo"),
      icon: "lucide:folder-input",
      onSelect: handlers.move,
    },
  ];

  return [
    quickActions,
    details,
    [syncSubmenuItem(t, handlers)],
    ...(folder && handlers.retention ? [[{
      label: t("retention.title"),
      icon: "lucide:history",
      onSelect: handlers.retention,
    }]] : []),
  ];
}
