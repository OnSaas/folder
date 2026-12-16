export type FileClickAction = "open" | "select";
export type FileClickZone = "icon" | "surface" | "menu";

type Clickable = {
  closest(selector: string): unknown;
  parentElement?: Clickable | null;
};

function clickable(target: EventTarget | null): Clickable | null {
  if (!target || typeof target !== "object") return null;
  const node = target as Clickable;
  if (typeof node.closest === "function") return node;
  const parent = node.parentElement;
  if (parent && typeof parent.closest === "function") return parent;
  return null;
}

// The zone follows the element under the pointer. A hardcoded "icon" argument
// on the row handler made the whole thumbnail select, including card blank.
export function fileClickZone(target: EventTarget | null): FileClickZone {
  const node = clickable(target);
  if (!node) return "surface";
  if (node.closest("[data-file-menu]")) return "menu";
  if (node.closest("[data-file-select]")) return "icon";
  return "surface";
}

export function fileClickAction(options: {
  multiSelect: boolean;
  deleted?: boolean;
  target?: "icon" | "surface" | "menu";
  shift?: boolean;
}): FileClickAction {
  if (options.target === "menu") return "open";
  return options.shift || options.target === "icon" || options.multiSelect || options.deleted
    ? "select"
    : "open";
}

export function resolveFileClick(
  target: EventTarget | null,
  options: { multiSelect: boolean; deleted?: boolean; shift?: boolean }
): FileClickAction | "ignore" {
  const zone = fileClickZone(target);
  if (zone === "menu") return "ignore";
  return fileClickAction({ ...options, target: zone });
}
