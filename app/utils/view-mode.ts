export const VIEW_MODES = ["list", "grid"] as const;

export type ViewMode = (typeof VIEW_MODES)[number];

export const DEFAULT_VIEW_MODE: ViewMode = "grid";

const LEGACY_VIEW_MODES: Record<string, ViewMode> = {
  list: "list",
  table: "list",
  grid: "grid",
  "grid-compact": "grid",
};

export function isViewMode(value: unknown): value is ViewMode {
  return VIEW_MODES.includes(value as ViewMode);
}

export function normalizeViewMode(value: unknown): ViewMode {
  if (typeof value !== "string") return DEFAULT_VIEW_MODE;
  return LEGACY_VIEW_MODES[value.trim().toLowerCase()] ?? DEFAULT_VIEW_MODE;
}

export function viewModeDir(value: unknown): "row" | "col" {
  return normalizeViewMode(value) === "list" ? "row" : "col";
}
