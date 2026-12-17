import { storageTypeIcon } from "./storage-icon";

export const ASIDE_STORAGE_KEY = "folder-aside";
export const ASIDE_OPEN = "open";
export const ASIDE_CLOSED = "closed";
export const DESKTOP_ASIDE_QUERY = "(min-width: 640px)";

export function parseAsidePreference(
  raw: string | null | undefined
): boolean | null {
  if (raw === ASIDE_OPEN) return true;
  if (raw === ASIDE_CLOSED) return false;
  return null;
}

export function defaultAsideOpen(isDesktop: boolean): boolean {
  return isDesktop;
}

export function resolveAsideOpen(
  raw: string | null | undefined,
  isDesktop: boolean
): boolean {
  const stored = parseAsidePreference(raw);
  return stored === null ? defaultAsideOpen(isDesktop) : stored;
}

function stripSlash(path: string) {
  return path.length > 1 ? path.replace(/\/$/, "") : path;
}

// Settings, WebDAV and storage management are separate sidebar destinations.
// Legacy in-page hashes (#dav, #storage) redirect to their own pages, so the
// settings item stays on `/settings` whatever the hash is.
export function isAsideItemActive(to: string, path: string, hash: string): boolean {
  const [itemPath, itemHash] = to.split("#");
  const normalized = stripSlash(itemPath || "/");
  const current = stripSlash(path || "/");
  if (normalized === "/settings") return current === "/settings";
  if (normalized.startsWith("/mount/")) {
    return current === normalized || current.startsWith(`${normalized}/`);
  }
  if (itemHash) return current === normalized && hash === `#${itemHash}`;
  return current === normalized;
}

export type AsideWorkplace = {
  id?: string;
  mountPath: string;
  name: string;
  type?: string;
  status?: string;
  readOnly?: boolean;
  enabled?: boolean;
  showInSidebar?: boolean;
};

export function selectAsideMounts<T extends AsideWorkplace>(storages: T[]): T[] {
  return storages.filter(
    (item) => item.id !== "primary" && item.enabled && item.showInSidebar !== false
  );
}

export type AsideMount = {
  mountPath: string;
  name: string;
  type?: string;
  status?: string;
  readOnly?: boolean;
};

export type AsideLabels = {
  home: string;
  recent: string;
  favorites: string;
  sync: string;
  webdav: string;
  storageManage: string;
  trash: string;
  settings: string;
  readOnly: string;
};

export type AsideItem = {
  label: string;
  icon: string;
  to: string;
  status?: string;
  readOnly?: boolean;
  readOnlyLabel?: string;
};

export type AsideGroup = {
  key: "places" | "storage" | "library" | "system";
  items: AsideItem[];
};

// Single source of navigation order for the desktop sidebar and the mobile
// drawer. `mounts` must already be filtered (no primary storage, enabled only).
export function buildAsideGroups(
  labels: AsideLabels,
  mounts: AsideMount[],
  displayName: (name: string) => string = (name) => name
): AsideGroup[] {
  const groups: AsideGroup[] = [
    {
      key: "places",
      items: [
        { label: labels.home, icon: "lucide:home", to: "/" },
        { label: labels.recent, icon: "lucide:clock", to: "/recent" },
        { label: labels.favorites, icon: "lucide:star", to: "/favorites" },
      ],
    },
  ];

  if (mounts.length) {
    groups.push({
      key: "storage",
      items: mounts.map((mount) => ({
        label: displayName(mount.name),
        icon: storageTypeIcon(mount.type),
        to: `/mount/${mount.mountPath}/`,
        status: mount.status,
        readOnly: mount.readOnly,
        readOnlyLabel: labels.readOnly,
      })),
    });
  }

  groups.push(
    {
      key: "library",
      items: [
        { label: labels.sync, icon: "lucide:refresh-cw", to: "/sync" },
        { label: labels.webdav, icon: "lucide:plug", to: "/webdav-settings" },
        { label: labels.storageManage, icon: "lucide:database", to: "/storage" },
      ],
    },
    {
      key: "system",
      items: [
        { label: labels.trash, icon: "lucide:trash", to: "/trash" },
        { label: labels.settings, icon: "lucide:settings", to: "/settings#general" },
      ],
    }
  );

  return groups;
}
