export type FileClickAction = "open" | "select";

export function fileClickAction(options: {
  multiSelect: boolean;
  deleted?: boolean;
  target?: "icon" | "surface";
}): FileClickAction {
  return options.target === "icon" || options.multiSelect || options.deleted ? "select" : "open";
}
