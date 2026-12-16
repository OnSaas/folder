import { isFolderDescendant } from "~~/shared/utils/sync-scope";

export function nextSyncName(names: readonly string[], label: (number: number) => string) {
  const used = new Set(names.map(name => name.trim()));
  let number = names.length + 1;
  while (used.has(label(number))) number++;
  return label(number);
}

export function syncFolderLabel(path: string, root: string) {
  const prefix = path.replace(/^\/+|\/+$/g, "");
  return prefix ? `/${prefix}` : root;
}

export function foldersWithinSource(folders: string[], root: string) {
  return folders.filter(folder => !root || folder === root || isFolderDescendant(folder, root));
}

export function targetChildPrefix(parent: string, input: string) {
  const name = input.trim();
  if (!name || name === "." || name === ".." || /[/\\\u0000-\u001f\u007f]/.test(name)) return;
  const path = parent ? `${parent}/${name}` : name;
  if (path.length > 1024 || path === ".trash" || path.startsWith(".trash/") ||
    /^[a-z][a-z\d+.-]*:/i.test(path)) return;
  try {
    if (decodeURIComponent(path) !== path) return;
  } catch {
    // The existing sync parser treats malformed escape sequences literally.
  }
  return path;
}
