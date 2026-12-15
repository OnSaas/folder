export type FileClickAction = "open" | "select";

export function fileClickAction(options: {
  multiSelect: boolean;
  deleted?: boolean;
}): FileClickAction {
  return options.multiSelect || options.deleted ? "select" : "open";
}
