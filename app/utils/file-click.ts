export type FileClickAction = "open" | "select";
export type FileClickZone = "icon" | "upper" | "lower" | "surface" | "menu";
export type FileLayout = "row" | "col";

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

// The zone follows the element under the pointer. Grid cards split into an
// upper preview area (open) and a lower info area (select). List rows keep
// their existing glyph-select / surface-open split.
export function fileClickZone(
  target: EventTarget | null,
  dir: FileLayout = "row"
): FileClickZone {
  const node = clickable(target);
  if (!node) return "surface";
  if (node.closest("[data-file-menu]")) return "menu";
  if (dir === "col") {
    if (node.closest("[data-file-upper]")) return "upper";
    if (node.closest("[data-file-lower]")) return "lower";
    return "lower";
  }
  if (node.closest("[data-file-select]")) return "icon";
  return "surface";
}

export function fileClickAction(options: {
  dir?: FileLayout;
  multiSelect: boolean;
  deleted?: boolean;
  target?: FileClickZone;
  shift?: boolean;
}): FileClickAction {
  if (options.target === "menu") return "open";
  if (options.dir === "col") {
    if (options.shift) return "select";
    return options.target === "upper" ? "open" : "select";
  }
  return options.shift || options.target === "icon" || options.multiSelect || options.deleted
    ? "select"
    : "open";
}

export function resolveFileClick(
  target: EventTarget | null,
  options: {
    dir?: FileLayout;
    multiSelect: boolean;
    deleted?: boolean;
    shift?: boolean;
  }
): FileClickAction | "ignore" {
  const zone = fileClickZone(target, options.dir ?? "row");
  if (zone === "menu") return "ignore";
  return fileClickAction({ ...options, target: zone });
}
