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

type MenuItem = {
  label?: string;
  icon?: string;
  color?: string;
  type?: string;
  href?: string;
  target?: string;
  disabled?: boolean;
  kbds?: string[];
  onSelect?: () => void;
  children?: MenuItem[];
};

export type SyncSubmenuHandlers = Pick<
  FileMenuHandlers,
  "crossCopy" | "crossMove" | "addSync"
>;

export type SyncSubmenuOptions = {
  disableMoveAcross?: boolean;
};

export function syncSubmenuItem(
  t: Translate,
  handlers: SyncSubmenuHandlers,
  options: SyncSubmenuOptions = {}
): MenuItem {
  return {
    label: t("operations.sync"),
    icon: "lucide:refresh-cw",
    children: [
      {
        label: t("operations.copyAcross"),
        icon: "lucide:copy",
        onSelect: handlers.crossCopy,
      },
      {
        label: t("operations.moveAcross"),
        icon: "lucide:folder-input",
        ...(options.disableMoveAcross ? { disabled: true } : {}),
        onSelect: handlers.crossMove,
      },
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
  selected = false
): MenuItem[][] {
  if (file.deletedAt) {
    return [
      [
        {
          label: t("file.restore"),
          icon: "lucide:undo-2",
          onSelect: handlers.restore,
        },
      ],
      [
        {
          label: t("file.deleteForever"),
          icon: "lucide:trash-2",
          color: "error",
          onSelect: handlers.purge,
        },
      ],
    ];
  }

  const folder = file.type === "folder";
  const open: MenuItem[] = [
    {
      label: t("file.open"),
      icon: "lucide:eye",
      type: "link",
      href: `/preview/${file.path}`,
      target: "_blank",
      disabled: folder,
    },
    ...(folder
      ? []
      : [
          {
            label: t("file.openWith"),
            icon: "lucide:external-link",
            children: [
              {
                label: t("file.editor"),
                icon: "i-lucide-monitor",
                disabled: true,
              },
            ],
          },
        ]),
    {
      label: t("file.download"),
      icon: "i-lucide-download",
      href: `/api/files/download/${file.id}`,
      target: "_blank",
    },
  ];
  const edit: MenuItem[] = [
    {
      label: selected ? t("file.deselect") : t("file.select"),
      icon: selected ? "lucide:square-check" : "lucide:square",
      onSelect: handlers.select,
    },
    {
      label: file.isFavorite ? t("file.removeFavorite") : t("file.addFavorite"),
      icon: "lucide:star",
      color: file.isFavorite ? "error" : undefined,
      onSelect: handlers.favorite,
    },
    {
      label: t("file.rename"),
      icon: "lucide:pencil",
      kbds: ["meta", "R"],
      onSelect: handlers.rename,
    },
    {
      label: t("file.makeCopy"),
      icon: "lucide:copy",
      kbds: ["meta", "D"],
      onSelect: handlers.copy,
    },
    {
      label: t("file.moveTo"),
      icon: "lucide:folder-input",
      onSelect: handlers.move,
    },
  ];
  const sync: MenuItem[] = [syncSubmenuItem(t, handlers)];
  const retention: MenuItem[] = folder && handlers.retention
    ? [
        {
          label: t("retention.title"),
          icon: "lucide:history",
          onSelect: handlers.retention,
        },
      ]
    : [];
  const danger: MenuItem[] = [
    {
      label: t("file.moveToTrash"),
      icon: "lucide:trash",
      kbds: ["meta", "backspace"],
      onSelect: handlers.trash,
    },
  ];
  return [open, edit, sync, retention, danger].filter((group) => group.length > 0);
}
