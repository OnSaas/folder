export const storageTypeIcons = {
  r2: "lucide:server",
  s3: "lucide:database",
  webdav: "lucide:plug",
  openlist: "lucide:list-tree",
  onedrive: "lucide:cloud",
  gdrive: "lucide:folder-sync",
} as const;

export function storageTypeIcon(type?: string | null): string {
  if (type && Object.prototype.hasOwnProperty.call(storageTypeIcons, type)) {
    return storageTypeIcons[type as keyof typeof storageTypeIcons];
  }
  return "lucide:hard-drive";
}
