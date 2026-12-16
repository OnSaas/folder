export const MAX_SYNC_FOLDERS = 50;

export function isFolderDescendant(path: string, folder: string) {
  return path.startsWith(`${folder}/`);
}
